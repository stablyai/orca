import { mkdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { acpRunFolder } from '../launch/acp-private-temp'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { awaitWithAbort, resolveSharedServerTempRoot } from './acp-shared-server-process'

/** Creates an empty `cwd` subfolder inside a private temp dir, running `cleanupOnError` on failure. */
export async function createSharedServerIsolatedCwd(
  tempFolder: string,
  cleanupOnError: () => Promise<void>
): Promise<string> {
  const emptyCwd = join(tempFolder, 'cwd')
  try {
    await mkdir(emptyCwd, { recursive: true, mode: 0o700 })
  } catch (error) {
    await cleanupOnError().catch(() => undefined)
    throw error
  }
  return emptyCwd
}

/** Allocates a private temp folder for a shared server launch and returns its env overlay + cleanup. */
export async function withSharedServerTempDirectory(
  launch: ProviderProcessLaunch,
  dataDirectory: string,
  agent: string,
  logger?: StructuredAgentSessionLogger,
  isolatedCwd?: boolean
): Promise<{ launch: ProviderProcessLaunch; cleanupTemp: () => Promise<void> }> {
  const root = await resolveSharedServerTempRoot(join(dataDirectory, 'acp-temp', agent))
  const folder = await acpRunFolder(root, logger)
  const cwd = isolatedCwd
    ? await createSharedServerIsolatedCwd(folder.path, folder.remove)
    : launch.cwd
  return {
    cleanupTemp: folder.remove,
    launch: {
      ...launch,
      ...(cwd === undefined ? {} : { cwd }),
      env: { ...launch.env, TMPDIR: folder.path, TEMP: folder.path, TMP: folder.path }
    }
  }
}

/** Tracks one unref'd idle-stop timer per pooled shared server. */
export class AcpSharedServerIdleTimers<
  Server extends { readonly leases: { readonly size: number }; readonly exited: boolean }
> {
  private readonly timers = new Map<Server, ReturnType<typeof setTimeout>>()

  schedule(server: Server, delayMs: number, onIdle: () => void): void {
    if (server.leases.size > 0 || this.timers.has(server)) {
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(server)
      if (server.leases.size === 0 && !server.exited) {
        onIdle()
      }
    }, delayMs)
    timer.unref?.()
    this.timers.set(server, timer)
  }

  cancel(server: Server): void {
    clearTimeout(this.timers.get(server))
    this.timers.delete(server)
  }
}

/** Tracks in-flight spec resolutions so `closeAll()` aborts them and awaits probe termination. */
export class SharedServerSpecResolver {
  private readonly active = new Set<Promise<unknown>>()
  private readonly closeController = new AbortController()

  async resolve<T>(
    callerSignal: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const signal = callerSignal
      ? AbortSignal.any([this.closeController.signal, callerSignal])
      : this.closeController.signal
    const pending = run(signal)
    const settled = pending.then(
      () => undefined,
      () => undefined
    )
    this.active.add(settled)
    try {
      return await awaitWithAbort(pending, signal)
    } catch (error) {
      if (signal.aborted) {
        await settled
      }
      throw error
    } finally {
      void settled.finally(() => this.active.delete(settled))
    }
  }

  async closeAll(): Promise<void> {
    this.closeController.abort(new AcpConnectionClosedError('ACP shared server pool is closed'))
    await Promise.allSettled(this.active)
  }
}

const LOG_FILE_FLAG_RE = /^--?log-file$/
const LOG_FILE_INLINE_RE = /^(--?log-file=)(.+)$/
const ADD_DIR_FLAG_RE = /^--?add-dir$/
const ADD_DIR_INLINE_RE = /^(--?add-dir=)(.+)$/

/** Resolves relative `--log-file` against `logBase` and relative `--add-dir` against `addDirBase`, stopping at `--`. */
export function resolveRelativeSharedServerArgs(
  args: readonly string[],
  logBase?: string,
  addDirBase?: string
): string[] {
  if (!logBase && !addDirBase) {
    return [...args]
  }
  const out: string[] = []
  let afterSeparator = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (afterSeparator || arg === '--') {
      afterSeparator ||= arg === '--'
      out.push(arg)
      continue
    }
    if (LOG_FILE_FLAG_RE.test(arg) || ADD_DIR_FLAG_RE.test(arg)) {
      out.push(arg)
      const next = args[i + 1]
      if (next !== undefined) {
        const base = ADD_DIR_FLAG_RE.test(arg) ? addDirBase : logBase
        out.push(isAbsolute(next) || !base ? next : resolve(base, next))
        i += 1
      }
      continue
    }
    const logInline = LOG_FILE_INLINE_RE.exec(arg)
    if (logInline && logBase && !isAbsolute(logInline[2]!)) {
      out.push(`${logInline[1]!}${resolve(logBase, logInline[2]!)}`)
      continue
    }
    const addDirInline = ADD_DIR_INLINE_RE.exec(arg)
    if (addDirInline && addDirBase && !isAbsolute(addDirInline[2]!)) {
      out.push(`${addDirInline[1]!}${resolve(addDirBase, addDirInline[2]!)}`)
      continue
    }
    out.push(arg)
  }
  return out
}
