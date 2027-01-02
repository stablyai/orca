import { connect, type Socket } from 'node:net'
import { spawnProcess } from '@orca/process-host'
import type {
  WorkerThreadChildErrorPayload,
  WorkerThreadChildEvent,
  WorkerThreadChildRequest,
  WorkerThreadProviderOwnerSpec
} from './worker-thread-child-process-protocol'

const CONNECT_TIMEOUT_MS = 5_000
const PROVIDER_PIPE_FDS = [1, 2, 3, 4, 5, 6, 7] as const

type ProviderOwnerPort = {
  postMessage(event: WorkerThreadChildEvent): void
}

function connectPipe(path: string, nonce: string, fd: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    // The child shares this socket's description: an automatic end on EOF would shut it down there too.
    const socket = connect({ path, allowHalfOpen: true })
    const timer = setTimeout(
      () => fail(new Error('Provider owner connection timed out')),
      CONNECT_TIMEOUT_MS
    )
    const fail = (error: Error): void => {
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    }
    socket.once('error', fail)
    socket.once('connect', () => {
      // The header precedes every byte the owner process writes, so the app reads it first.
      socket.write(`${nonce} ${fd}\n`, (error) => {
        if (error) {
          fail(error)
          return
        }
        clearTimeout(timer)
        socket.off('error', fail)
        socket.on('error', () => {})
        resolve(socket)
      })
    })
  })
}

export function toErrorPayload(error: unknown): WorkerThreadChildErrorPayload {
  if (!(error instanceof Error)) {
    return { message: String(error) }
  }
  const { code, errno, syscall, path }: NodeJS.ErrnoException = error
  return {
    message: error.message,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof errno === 'number' ? { errno } : {}),
    ...(typeof syscall === 'string' ? { syscall } : {}),
    ...(typeof path === 'string' ? { path } : {})
  }
}

function storageAdmissionDeniedError(
  code: 'canceled' | 'deadline_exceeded' | 'invalid_root_path',
  reason: string
): Error {
  return Object.assign(new Error(`storage_admission_denied:${code}:${reason}`), {
    code: 'STORAGE_ADMISSION_DENIED',
    terminal: true
  })
}

const HRTIME_NS_PATTERN = /^[1-9]\d*$/

function parseDeadlineHrtimeNs(
  admission: NonNullable<WorkerThreadProviderOwnerSpec['storageAdmission']>
): bigint | 'invalid' | undefined {
  if (admission.deadlineHrtimeNs === undefined) {
    return undefined
  }
  if (
    typeof admission.deadlineHrtimeNs !== 'string' ||
    !HRTIME_NS_PATTERN.test(admission.deadlineHrtimeNs)
  ) {
    return 'invalid'
  }
  try {
    const parsed = BigInt(admission.deadlineHrtimeNs)
    return parsed > 0n ? parsed : 'invalid'
  } catch {
    return 'invalid'
  }
}

function isAdmissionDeadlineExpired(
  admission: NonNullable<WorkerThreadProviderOwnerSpec['storageAdmission']>,
  deadlineHrtimeNs: bigint | 'invalid' | undefined
): boolean {
  if (deadlineHrtimeNs === 'invalid') {
    return true
  }
  if (deadlineHrtimeNs !== undefined) {
    return process.hrtime.bigint() >= deadlineHrtimeNs
  }
  return Date.now() >= admission.deadlineAtEpochMs
}

function postDeadlineExceeded(port: ProviderOwnerPort, id: number): void {
  port.postMessage({
    type: 'provider-owner-error',
    id,
    error: toErrorPayload(
      storageAdmissionDeniedError(
        'deadline_exceeded',
        'Storage admission expired before worker spawn'
      )
    )
  })
}

export function createProviderOwnerHandler(port: ProviderOwnerPort) {
  const cancels = new Map<number, { canceled: boolean }>()
  return (
    request: WorkerThreadChildRequest
  ): request is Extract<
    WorkerThreadChildRequest,
    { type: 'spawn-provider-owner' | 'cancel-provider-owner' }
  > => {
    if (request.type === 'cancel-provider-owner') {
      const state = cancels.get(request.id)
      if (state) {
        state.canceled = true
      }
      return true
    }
    if (request.type !== 'spawn-provider-owner') {
      return false
    }
    const admission = request.spec.storageAdmission
    const deadlineHrtimeNs = admission ? parseDeadlineHrtimeNs(admission) : undefined
    if (admission && isAdmissionDeadlineExpired(admission, deadlineHrtimeNs)) {
      postDeadlineExceeded(port, request.id)
      return true
    }
    const state = { canceled: false }
    cancels.set(request.id, state)
    void spawnWorkerThreadProviderOwner(
      port,
      request.id,
      request.spec,
      () => state.canceled,
      deadlineHrtimeNs
    ).finally(() => {
      cancels.delete(request.id)
    })
    return true
  }
}

/** Spawns orca-provider-exec on the worker thread so posix_spawn never blocks Electron's main thread. */
export async function spawnWorkerThreadProviderOwner(
  port: ProviderOwnerPort,
  id: number,
  spec: WorkerThreadProviderOwnerSpec,
  isCanceled: () => boolean = () => false,
  parsedDeadlineHrtimeNs?: bigint | 'invalid'
): Promise<void> {
  const entryAdmission = spec.storageAdmission
  const deadlineHrtimeNs =
    parsedDeadlineHrtimeNs !== undefined
      ? parsedDeadlineHrtimeNs
      : entryAdmission
        ? parseDeadlineHrtimeNs(entryAdmission)
        : undefined
  if (entryAdmission && isAdmissionDeadlineExpired(entryAdmission, deadlineHrtimeNs)) {
    postDeadlineExceeded(port, id)
    return
  }
  const pipes = await Promise.allSettled(
    PROVIDER_PIPE_FDS.map((fd) => connectPipe(spec.path, spec.nonce, fd))
  )
  const sockets = pipes.flatMap((pipe) => (pipe.status === 'fulfilled' ? [pipe.value] : []))
  try {
    if (sockets.length !== PROVIDER_PIPE_FDS.length) {
      throw new Error('Provider owner connection failed')
    }
    const admission = spec.storageAdmission
    if (isCanceled()) {
      throw admission
        ? storageAdmissionDeniedError('canceled', 'Storage admission canceled before worker spawn')
        : new Error('Provider launch canceled')
    }
    if (admission) {
      if (isAdmissionDeadlineExpired(admission, deadlineHrtimeNs)) {
        throw storageAdmissionDeniedError(
          'deadline_exceeded',
          'Storage admission expired before worker spawn'
        )
      }
      if (spec.cwd !== admission.canonicalCwd) {
        throw storageAdmissionDeniedError(
          'invalid_root_path',
          'Worker spawn cwd does not match admitted canonical cwd'
        )
      }
    }
    const child = spawnProcess({
      program: spec.program,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
      detached: true,
      stdio: ['ignore', ...sockets]
    })
    child.on('error', () => {})
    const pid = await new Promise<number | NodeJS.ErrnoException>((resolve) => {
      if (child.pid !== undefined) {
        resolve(child.pid)
        return
      }
      child.once('error', resolve)
    })
    if (typeof pid !== 'number') {
      port.postMessage({ type: 'provider-owner-error', id, error: toErrorPayload(pid) })
      return
    }
    // Keep the worker alive until this detached owner exits so libuv reaps it instead of leaving a zombie.
    child.once('exit', () => port.postMessage({ type: 'provider-owner-exit', id }))
    port.postMessage({ type: 'provider-owner-spawned', id, pid })
  } catch (error) {
    port.postMessage({ type: 'provider-owner-error', id, error: toErrorPayload(error) })
  } finally {
    // Close only this worker's descriptors (never end/shutdown); main's ProviderOwnerListener owns the pipes.
    for (const socket of sockets) {
      socket.destroy()
    }
  }
}
