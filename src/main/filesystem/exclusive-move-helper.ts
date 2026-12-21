import { access, constants } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { signalProcessTree } from '@orca/process-host/process-tree-termination'
import { nativeFileLockBinaryPath } from './native-file-lock-binary'

export const EXCLUSIVE_MOVE_MAX_PATHS = 32
const READY = 'ready exclusive-move-v1'
const FAILED_RE = /^failed ([a-z]+) ([A-Za-z0-9_]+)$/
const ERR_RE = /^err (occupied|busy|unsupported|other) ([A-Za-z0-9_]+)$/
const EXIT_MAP: Record<number, [ExclusiveMoveFailureKind, string]> = {
  2: ['protocol', 'helper rejected exclusive-move'],
  4: ['unsupported', 'unsupported storage or lock'],
  6: ['busy', 'exclusive lock busy']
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
type Detail = { step?: string; code?: string }
export class ExclusiveMoveSessionError extends Error {
  readonly step?: string
  readonly code?: string
  constructor(
    readonly kind: ExclusiveMoveFailureKind,
    message: string,
    d?: Detail
  ) {
    super(message)
    Object.assign(this, { name: 'ExclusiveMoveSessionError', step: d?.step, code: d?.code })
  }
}

const win = process.platform === 'win32'
const isAbs = (v: string) => Boolean(v && isAbsolute(v) && !/[\0\r\n]/.test(v))
const keyOf = (v: string) => (win ? resolve(v).toLowerCase() : resolve(v))
const err = (k: ExclusiveMoveFailureKind, m: string, d?: Detail) =>
  new ExclusiveMoveSessionError(k, m, d)

export async function openExclusiveMoveSession(
  opts: OpenExclusiveMoveSessionOptions
): Promise<ExclusiveMoveSession> {
  const { lockPath, signal, spawn = spawnProcess, commandTimeoutMs: timeoutMs = 5_000 } = opts
  const unique = [...new Set(opts.paths)]
  const lockKey = isAbs(lockPath) ? keyOf(lockPath) : ''
  const bad = unique.length < 2 || unique.length > EXCLUSIVE_MOVE_MAX_PATHS
  if (!lockKey || bad || unique.some((p) => !isAbs(p) || keyOf(p) === lockKey)) {
    throw err('protocol', 'lockPath and 2..32 distinct non-lock paths must be absolute')
  }
  const indexByPath = new Map(unique.map((p, i) => [p, i]))
  const program = opts.program ?? (await nativeFileLockBinaryPath())
  if (!isAbs(program)) {
    throw err('protocol', 'program must be absolute')
  }
  await access(program, win ? constants.F_OK : constants.X_OK).catch(() => {
    throw err('missing-binary', 'exclusive-move binary unavailable')
  })
  if (signal?.aborted) {
    throw err('aborted', 'session aborted')
  }
  const args = ['--exclusive-move-v1', lockPath, ...unique]
  const child = spawn({ program, args, stdio: 'pipe', detached: !win })
  child.stderr.on('error', () => {}).resume()
  let state: 'starting' | 'ready' | 'closed' = 'starting'
  let [exited, buf] = [false, '']
  let [closing, escalate, fatal]: [Promise<void>?, (() => void)?, Error?] = []
  let lastFail: { step: string; code: string } | undefined
  let pending: PromiseWithResolvers<string> | undefined
  let cmdTimer: ReturnType<typeof setTimeout> | undefined
  const ready = Promise.withResolvers<void>()
  const fb = () => !exited && child.kill('SIGKILL')
  const kill = () => !exited && void signalProcessTree(child, 'SIGKILL').then((o) => !o && fb(), fb)
  const failAll = (error: Error): void => {
    fatal ??= error
    const starting = state === 'starting'
    state = 'closed'
    clearTimeout(cmdTimer)
    pending?.reject(error)
    pending = cmdTimer = undefined
    if (starting) {
      ready.reject(error)
    }
  }
  const done = new Promise<void>((res) => {
    child.once('error', (e) => {
      failAll(err('failed', e.message))
      if (!child.pid) {
        exited = true
        res()
      }
    })
    child.once('close', (code) => {
      exited = true
      if (state === 'starting') {
        const hit = code !== null && Object.hasOwn(EXIT_MAP, code) ? EXIT_MAP[code] : null
        failAll(err(hit?.[0] ?? 'failed', hit?.[1] ?? `helper exited (${String(code)})`, lastFail))
      } else if (pending) {
        failAll(err('failed', `helper exited (${String(code)})`))
      }
      state = 'closed'
      res()
    })
  })
  const close = (force = false): Promise<void> => {
    signal?.removeEventListener('abort', onAbort)
    if (closing) {
      return (force && escalate?.(), closing)
    }
    state = 'closed'
    clearTimeout(cmdTimer)
    pending?.reject(err('failed', 'helper closed'))
    pending = cmdTimer = undefined
    child.stdin.end()
    return (closing = new Promise<void>((res) => {
      if (exited) {
        return res()
      }
      let t: ReturnType<typeof setTimeout> | undefined
      let g: typeof t
      const finish = () => (
        clearTimeout(t),
        clearTimeout(g),
        (t = g = escalate = undefined),
        signal?.removeEventListener('abort', onAbort),
        res()
      )
      escalate = () => (
        clearTimeout(t),
        (t = escalate = undefined),
        kill(),
        !exited && ((g = setTimeout(finish, 250)), g.unref?.())
      )
      void (force ? escalate() : (t = setTimeout(escalate, 1_000)))
      void done.then(finish, finish)
    }))
  }
  const abortWith = (error: Error) => (failAll(error), void close(true))
  const onAbort = (): void => abortWith(err('aborted', 'session aborted'))
  const onPipe = (e: Error) => state !== 'closed' && abortWith(err('failed', e.message || 'pipe'))
  child.stdin.on('error', onPipe)
  child.stdout.on('error', onPipe)
  child.stdout.on('end', () => state === 'ready' && abortWith(err('failed', 'stdout closed')))
  signal?.addEventListener('abort', onAbort, { once: true })
  void (signal?.aborted && onAbort())
  child.stdout.on('data', (chunk: Buffer) => {
    if (state === 'closed') {
      return
    }
    buf += chunk.toString('utf8')
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).replace(/\r$/, '')
      buf = buf.slice(nl + 1)
      if (line.length > 256) {
        return abortWith(err('protocol', 'stdout line exceeded bound'))
      }
      if (state === 'starting') {
        const m = FAILED_RE.exec(line)
        if (line === READY) {
          state = 'ready'
          ready.resolve()
        } else if (m) {
          lastFail = { step: m[1], code: m[2] }
        } else {
          return abortWith(err('protocol', `unexpected ready: ${line}`))
        }
      } else if (pending) {
        pending.resolve(line)
        pending = undefined
      } else {
        return abortWith(err('protocol', 'unsolicited output'))
      }
    }
    const over = buf.length > 256
    if (over || (buf.length > 0 && state === 'ready' && !pending)) {
      abortWith(err('protocol', over ? 'stdout line exceeded bound' : 'unsolicited output'))
    }
  })
  const bounded = async <T>(p: Promise<T>, label: string): Promise<T> => {
    const t = setTimeout(() => abortWith(err('timeout', `${label} timed out`)), timeoutMs)
    cmdTimer = t
    try {
      const v = await p.finally(() => (clearTimeout(t), cmdTimer === t && (cmdTimer = undefined)))
      if (fatal) {
        throw fatal
      }
      return v
    } catch (e) {
      await (closing ?? close(true))
      throw e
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
      const wait = bounded((pending = Promise.withResolvers<string>()).promise, 'command')
      child.stdin.write(`move ${fi} ${ti}\n`)
      const line = await wait
      if (line === 'ok') {
        return { ok: true }
      }
      const m = ERR_RE.exec(line)
      const k = m?.[1]
      if (m && (k === 'occupied' || k === 'busy' || k === 'unsupported' || k === 'other')) {
        return { ok: false, kind: k, code: m[2] }
      }
      await close(true)
      throw err('protocol', `invalid ack: ${line}`)
    }
  }
}
