import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acpConnectionProtocolOptions } from '../launch/acp-client-info'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { acpTextTaskLaunch } from './acp-text-task-launch'
import {
  acpTextTaskArgs,
  acpTextTaskEnv,
  denyAcpTextTaskPermission,
  rejectAcpTextTaskWork,
  TASK_ENV_TO_DELETE
} from './acp-text-task-policy'

const SIDECAR_CLIENT_INFO = { name: 'orca-prompt-suggestion', version: '1' }

export type WarmSidecarWorker = {
  key: string
  connection: AcpStructuredConnection
  cwd: string
  authMethodId?: string
  release: () => void
  idleTimer: ReturnType<typeof setTimeout> | null
  lastUsedAt: number
  chain: Promise<void>
  inFlight: number
  tainted: boolean
  disposed: boolean
  cleanupPromise: Promise<void> | null
}

export type WarmSidecarPoolDeps = Pick<
  AcpStructuredSessionAdapterDeps,
  'spec' | 'textTaskLaunch' | 'connect' | 'dataDirectory' | 'logger'
> & {
  preparePrivateTempConnect?: (
    closedBeforeSpawn: () => void
  ) => Promise<AcpStructuredSessionAdapterDeps['connect']>
}

type RetainedFailedSidecars = Map<AcpStructuredConnection, () => Promise<void>>

export const isHealthyWarmSidecar = (
  worker: WarmSidecarWorker | undefined
): worker is WarmSidecarWorker =>
  Boolean(
    worker &&
    !worker.disposed &&
    !worker.tainted &&
    !worker.connection.exited &&
    !worker.connection.closed
  )

export function pickOldestIdleWarmSidecar(
  workers: Iterable<WarmSidecarWorker>
): WarmSidecarWorker | undefined {
  let oldest: WarmSidecarWorker | undefined
  for (const worker of workers) {
    if (worker.inFlight === 0 && (!oldest || worker.lastUsedAt < oldest.lastUsedAt)) {
      oldest = worker
    }
  }
  return oldest
}

export function pruneExitedWarmSidecars(
  retainedFailed: RetainedFailedSidecars,
  pendingCleanups: Set<Promise<void>>
): void {
  for (const [conn, cleanup] of retainedFailed) {
    if (!conn.exited) {
      continue
    }
    retainedFailed.delete(conn)
    const task = cleanup()
    pendingCleanups.add(task)
    void task.finally(() => {
      pendingCleanups.delete(task)
    })
  }
}

export async function closeRetainedWarmSidecars(
  retainedFailed: RetainedFailedSidecars
): Promise<boolean> {
  const results = await Promise.all(
    [...retainedFailed.entries()].map(async ([conn, cleanup]) => {
      if (conn.exited) {
        retainedFailed.delete(conn)
        await cleanup()
        return true
      }
      const closed = await conn.close().catch(() => false)
      if (closed || conn.exited) {
        retainedFailed.delete(conn)
        await cleanup()
        return true
      }
      return false
    })
  )
  return results.every(Boolean)
}

export async function disposeWarmSidecarWorker(
  worker: WarmSidecarWorker,
  workers: Map<string, WarmSidecarWorker>,
  retainedFailed: Map<AcpStructuredConnection, () => Promise<void>>,
  clearIdleTimer: (worker: WarmSidecarWorker) => void
): Promise<boolean> {
  const cleanupFiles = (): Promise<void> => {
    worker.cleanupPromise ??= rm(worker.cwd, { recursive: true, force: true })
      .catch(() => undefined)
      .finally(() => {
        worker.release()
      })
    return worker.cleanupPromise
  }
  if (worker.disposed) {
    if (worker.connection.exited) {
      retainedFailed.delete(worker.connection)
      await cleanupFiles()
      return true
    }
    return !retainedFailed.has(worker.connection)
  }
  worker.disposed = true
  clearIdleTimer(worker)
  if (workers.get(worker.key) === worker) {
    workers.delete(worker.key)
  }
  const closed = worker.connection.exited
    ? true
    : await worker.connection.close().catch(() => false)
  if (closed || worker.connection.exited) {
    retainedFailed.delete(worker.connection)
    await cleanupFiles()
    return true
  }
  retainedFailed.set(worker.connection, cleanupFiles)
  return false
}

export async function openWarmSidecarWorker(input: {
  key: string
  accountHome: AgentSessionAccountHome
  deps: WarmSidecarPoolDeps
  requestTimeoutMs: number
  now: () => number
  signal: AbortSignal
  shouldExecute?: () => boolean
  onExit: (worker: WarmSidecarWorker) => void
  onUnprovenClose: (connection: AcpStructuredConnection, cleanup: () => Promise<void>) => void
}): Promise<WarmSidecarWorker | null> {
  const { deps, signal, shouldExecute } = input
  const { spec, textTaskLaunch: invocation } = deps
  if (!invocation) {
    return null
  }
  const gate = spec.launchGate?.enter(signal)
  const openSignal = gate ? AbortSignal.any([gate.signal, signal]) : signal
  let released = false
  let targetRelease = (): void => {}
  const release = (): void => {
    if (!released) {
      released = true
      targetRelease()
    }
  }
  let cwd = ''
  let connection: AcpStructuredConnection | undefined
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  let cleanupPromise: Promise<void> | null = null
  const cleanupCwdAndRelease = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      if (cwd) {
        const dir = cwd
        cwd = ''
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
      release()
    })()
    return cleanupPromise
  }
  try {
    const target = await acpTextTaskLaunch(spec, input.accountHome, deps)
    if (!target) {
      return null
    }
    targetRelease = target.release
    const launch = await waitForPromiseWithSignal(
      target.prepare(invocation, () => openSignal.throwIfAborted()),
      openSignal
    )
    if (!launch || shouldExecute?.() === false) {
      release()
      return null
    }
    cwd = await mkdtemp(join(tmpdir(), 'orca-suggest-'))
    const extraArgs =
      spec.agent === 'antigravity'
        ? ['--include-default-customizations=false', '--disable-telemetry']
        : []
    const failed = new AbortController()
    const deadline = new AbortController()
    const deadlineStartedAt = Date.now()
    let remainingMs = input.requestTimeoutMs
    deadlineTimer = setTimeout(
      () => deadline.abort(new Error('Warm sidecar init timed out')),
      remainingMs
    )
    const initSignal = AbortSignal.any([openSignal, failed.signal, deadline.signal])
    const checkCurrent = (): void => {
      initSignal.throwIfAborted()
      if (shouldExecute?.() === false) {
        throw new Error('stale sidecar start')
      }
    }
    const spawn = (connect: typeof deps.connect): AcpStructuredConnection => {
      const conn = connect(
        {
          ...launch,
          env: acpTextTaskEnv(spec.agent, launch.env),
          cwd,
          args: [...acpTextTaskArgs(launch.spec), ...extraArgs],
          envToDelete: [...launch.envToDelete, ...TASK_ENV_TO_DELETE]
        },
        {
          ...acpConnectionProtocolOptions(launch.spec, SIDECAR_CLIENT_INFO),
          signIn: spec.signIn,
          onPermission: (request) =>
            spec.agent === 'antigravity'
              ? denyAcpTextTaskPermission(request)
              : rejectAcpTextTaskWork(failed),
          onRequest: () => rejectAcpTextTaskWork(failed)
        }
      )
      connection = conn
      spec.launchGate?.retain(conn)
      return conn
    }
    const openConnection = (): Promise<AcpStructuredConnection> => {
      if (spec.privateTempDirectory) {
        if (!deps.preparePrivateTempConnect) {
          return Promise.reject(
            new Error(`Private temp directory required for ${spec.agent} warm sidecar`)
          )
        }
        return deps.preparePrivateTempConnect(checkCurrent).then(spawn)
      }
      return Promise.resolve().then(() => {
        checkCurrent()
        return spawn(deps.connect)
      })
    }
    const opened = await waitForPromiseWithSignal(openConnection(), initSignal)
    if (opened.pid === undefined) {
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer)
        deadlineTimer = null
      }
      remainingMs = Math.max(1, remainingMs - Math.max(0, Date.now() - deadlineStartedAt))
      await waitForPromiseWithSignal(opened.spawned, AbortSignal.any([openSignal, failed.signal]))
      deadlineTimer = setTimeout(
        () => deadline.abort(new Error('Warm sidecar init timed out')),
        remainingMs
      )
    }
    const initialized = await waitForPromiseWithSignal(opened.initialize(), initSignal)
    const authMethodId = spec.authMethod?.({
      advertised: initialized.authMethods?.map((method) => method.id) ?? [],
      env: launch.env,
      antigravityChatAuth: launch.antigravityChatAuth
    })
    const worker: WarmSidecarWorker = {
      key: input.key,
      connection: opened,
      cwd,
      authMethodId,
      release,
      idleTimer: null,
      lastUsedAt: input.now(),
      chain: Promise.resolve(),
      inFlight: 0,
      tainted: false,
      disposed: false,
      cleanupPromise: null
    }
    opened.onExit(() => input.onExit(worker))
    return worker
  } catch (error) {
    if (connection) {
      const closed = await connection.close().catch(() => false)
      if (!closed && !connection.exited) {
        input.onUnprovenClose(connection, cleanupCwdAndRelease)
        connection.onExit(() => {
          void cleanupCwdAndRelease()
        })
        throw error
      }
    }
    await cleanupCwdAndRelease()
    throw error
  } finally {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer)
    }
    gate?.leave()
  }
}
