import { access, constants } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { signalProcessTree } from '@orca/process-host/process-tree-termination'
import { nativeFileLockBinaryPath } from './native-file-lock-binary'

export const EXCLUSIVE_MOVE_MAX_PATHS = 32
const READY_LINE = 'ready exclusive-move-v1'
const FAILED_LINE = /^failed ([a-z]+) ([A-Za-z0-9_]+)$/
const MOVE_ERR_KINDS: Readonly<Record<string, ExclusiveMoveErrorKind>> = {
  occupied: 'occupied',
  busy: 'busy',
  unsupported: 'unsupported',
  other: 'other'
}

export type ExclusiveMoveErrorKind = 'occupied' | 'busy' | 'unsupported' | 'other'
export type ExclusiveMoveResult =
  | { ok: true }
  | { ok: false; kind: ExclusiveMoveErrorKind; code: string }
export type ExclusiveMoveFailureKind =
  | 'busy'
  | 'unsupported'
  | 'missing-binary'
  | 'protocol'
  | 'timeout'
  | 'aborted'
  | 'failed'

export class ExclusiveMoveSessionError extends Error {
  readonly kind: ExclusiveMoveFailureKind
  readonly step?: string
  readonly code?: string
  constructor(
    kind: ExclusiveMoveFailureKind,
    message: string,
    details?: { step?: string; code?: string }
  ) {
    super(message)
    this.name = 'ExclusiveMoveSessionError'
    this.kind = kind
    this.step = details?.step
    this.code = details?.code
  }
}

export type ExclusiveMoveSession = {
  held: () => boolean
  move: (fromPath: string, toPath: string) => Promise<ExclusiveMoveResult>
  close: () => Promise<void>
}
export type OpenExclusiveMoveSessionOptions = {
  lockPath: string
  paths: readonly string[]
  signal?: AbortSignal
  commandTimeoutMs?: number
  program?: string
  spawn?: PipedProcessSpawner
}

const isAbs = (v: string) => Boolean(v && isAbsolute(v) && !/[\0\r\n]/.test(v))
const err = (k: ExclusiveMoveFailureKind, m: string, d?: { step?: string; code?: string }) =>
  new ExclusiveMoveSessionError(k, m, d)
const EXIT_MAP: Record<number, [ExclusiveMoveFailureKind, string]> = {
  2: ['protocol', 'helper rejected exclusive-move'],
  4: ['unsupported', 'unsupported storage or lock'],
  6: ['busy', 'exclusive lock busy']
}

/** Spawns one locked native helper process for serialized exclusive non-replacing moves. */
export async function openExclusiveMoveSession(
  options: OpenExclusiveMoveSessionOptions
): Promise<ExclusiveMoveSession> {
  const { lockPath, signal, spawn = spawnProcess, commandTimeoutMs: timeoutMs = 5_000 } = options
  const uniquePaths = [...new Set(options.paths)]
  const count = uniquePaths.length
  if (
    !isAbs(lockPath) ||
    count < 2 ||
    count > EXCLUSIVE_MOVE_MAX_PATHS ||
    !uniquePaths.every(isAbs)
  ) {
    throw err('protocol', 'lockPath and 2..32 paths must be absolute')
  }
  const indexByPath = new Map(uniquePaths.map((p, i) => [p, i]))
  const program = options.program ?? (await nativeFileLockBinaryPath())
  if (!isAbs(program)) {
    throw err('protocol', 'program must be absolute')
  }
  const mode = process.platform === 'win32' ? constants.F_OK : constants.X_OK
  await access(program, mode).catch(() => {
    throw err('missing-binary', 'exclusive-move binary unavailable')
  })
  if (signal?.aborted) {
    throw err('aborted', 'session aborted')
  }

  const child = spawn({
    program,
    args: ['--exclusive-move-v1', lockPath, ...uniquePaths],
    stdio: 'pipe',
    detached: process.platform !== 'win32'
  })
  ;[child.stdin, child.stdout, child.stderr].forEach((s) => s.on('error', () => {}))
  child.stderr.resume()

  let state: 'starting' | 'ready' | 'closed' = 'starting'
  let exited = false
  let closing: Promise<void> | undefined
  let buffer = ''
  let lastFailure: { step: string; code: string } | undefined
  let pending: PromiseWithResolvers<string> | null = null
  const ready = Promise.withResolvers<void>()

  const kill = (): void => {
    if (!exited) {
      void signalProcessTree(child, 'SIGKILL')
        .then((ok) => !ok && !exited && child.kill('SIGKILL'))
        .catch(() => !exited && child.kill('SIGKILL'))
    }
  }
  const failAll = (error: Error): void => {
    const starting = state === 'starting'
    state = 'closed'
    pending?.reject(error)
    pending = null
    if (starting) {
      ready.reject(error)
    }
  }
  const done = new Promise<void>((resolve) => {
    child.once('error', (e) => {
      failAll(err('failed', e.message))
      if (!child.pid) {
        exited = true
        resolve()
      }
    })
    child.once('close', (code) => {
      exited = true
      if (state === 'starting') {
        const hit = code !== null && Object.hasOwn(EXIT_MAP, code) ? EXIT_MAP[code] : null
        failAll(
          err(
            hit ? hit[0] : 'failed',
            hit ? hit[1] : `helper exited (${String(code)})`,
            lastFailure
          )
        )
      } else if (pending) {
        failAll(err('failed', `helper exited (${String(code)})`))
      }
      state = 'closed'
      resolve()
    })
  })
  const close = (force = false): Promise<void> =>
    (closing ??= (async () => {
      state = 'closed'
      child.stdin.end()
      const t = force ? (kill(), undefined) : setTimeout(kill, 1_000)
      try {
        await done
      } finally {
        clearTimeout(t)
        signal?.removeEventListener('abort', onAbort)
      }
    })())
  const onAbort = (): void => {
    failAll(err('aborted', 'session aborted'))
    void close(true)
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    if (buffer.length > 256 && !buffer.includes('\n')) {
      failAll(err('protocol', 'stdout line exceeded bound'))
      return kill()
    }
    for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).replace(/\r$/, '')
      buffer = buffer.slice(nl + 1)
      if (state === 'starting') {
        const m = FAILED_LINE.exec(line)
        if (line === READY_LINE) {
          state = 'ready'
          ready.resolve()
        } else if (m) {
          lastFailure = { step: m[1], code: m[2] }
        } else {
          failAll(err('protocol', `unexpected ready: ${line}`))
          return kill()
        }
      } else if (pending) {
        const cur = pending
        pending = null
        cur.resolve(line)
      } else {
        failAll(err('protocol', 'unsolicited output'))
        return kill()
      }
    }
  })

  const bounded = async <T>(p: Promise<T>, label: string): Promise<T> => {
    const t = setTimeout(() => {
      failAll(err('timeout', `${label} timed out`))
      kill()
    }, timeoutMs)
    try {
      return await p
    } catch (e) {
      await close(true)
      throw e
    } finally {
      clearTimeout(t)
    }
  }
  await bounded(ready.promise, 'startup')

  const held = (): boolean => state === 'ready' && !exited && !signal?.aborted
  return {
    held,
    close: () => close(false),
    move: async (fromPath: string, toPath: string): Promise<ExclusiveMoveResult> => {
      const [fi, ti] = [indexByPath.get(fromPath), indexByPath.get(toPath)]
      if (!held() || pending || fi === undefined || ti === undefined || fi === ti) {
        throw err('protocol', 'invalid move state or paths')
      }
      pending = Promise.withResolvers<string>()
      child.stdin.write(`move ${fi} ${ti}\n`)
      const line = await bounded(pending.promise, 'command')
      if (line === 'ok') {
        return { ok: true }
      }
      const m = /^err ([a-z]+) ([A-Za-z0-9_]+)$/.exec(line)
      const kind = m && Object.hasOwn(MOVE_ERR_KINDS, m[1]) ? MOVE_ERR_KINDS[m[1]] : null
      if (m && kind) {
        return { ok: false, kind, code: m[2] }
      }
      await close(true)
      throw err('protocol', `invalid ack: ${line}`)
    }
  }
}
