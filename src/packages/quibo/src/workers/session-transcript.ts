import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { HostAgent, HostAgentSession } from '../bridge/host-contract'
import {
  contextRuntime,
  readSessionContext,
  type ContextReading,
  type ContextRuntime
} from './session-context'

const FIRST_TAIL_BYTES = 256 * 1024
const MAX_TAIL_BYTES = 16 * 1024 * 1024
const MISS_RETRY_MS = 30_000
// Ids become file names, so nothing that could leave the session folder.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

export type ContextReaderOptions = { env?: NodeJS.ProcessEnv; home?: string }

export function createContextReader(options: ContextReaderOptions = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const roots = {
    claude: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects'),
    codex: path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions')
  }
  const files = new Map<string, { file: string | null; at: number }>()
  const readings = new Map<string, { stamp: string; reading: ContextReading }>()

  async function search(runtime: ContextRuntime, id: string): Promise<string | null> {
    const root = roots[runtime]
    try {
      if (runtime === 'claude') {
        for (const project of await readdir(root)) {
          const file = path.join(root, project, `${id}.jsonl`)
          if (await stat(file).catch(() => null)) {
            return file
          }
        }
        return null
      }
      // Codex files are `rollout-<time>-<id>.jsonl` under year/month/day folders.
      const match = (await readdir(root, { recursive: true })).find((name) =>
        name.endsWith(`-${id}.jsonl`)
      )
      return match ? path.join(root, match) : null
    } catch {
      return null
    }
  }

  async function locate(runtime: ContextRuntime, session: HostAgentSession) {
    if (session.kind === 'path') {
      return path.isAbsolute(session.value) && session.value.endsWith('.jsonl')
        ? session.value
        : null
    }
    if (!SESSION_ID.test(session.value)) {
      return null
    }
    const key = `${runtime}:${session.value}`
    const cached = files.get(key)
    if (cached && (cached.file || Date.now() - cached.at < MISS_RETRY_MS)) {
      return cached.file
    }
    const file = await search(runtime, session.value)
    files.set(key, { file, at: Date.now() })
    return file
  }

  async function readTail(
    runtime: ContextRuntime,
    file: string,
    size: number
  ): Promise<ContextReading> {
    const handle = await open(file, 'r')
    try {
      for (let length = FIRST_TAIL_BYTES; ; length *= 4) {
        const start = Math.max(0, size - length)
        const buffer = Buffer.alloc(size - start)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
        const text = buffer.toString('utf8', 0, bytesRead)
        // A tail that starts mid-line leaves a fragment that does not parse.
        const reading = readSessionContext(runtime, text)
        const found = reading.state === 'known' || reading.reason !== 'no-usage'
        if (found || start === 0 || length >= MAX_TAIL_BYTES) {
          return reading
        }
      }
    } finally {
      await handle.close()
    }
  }

  /** When the session transcript was last written, or null without one. */
  async function activityAt(agent: HostAgent): Promise<number | null> {
    const runtime = contextRuntime(agent.kind)
    const file = runtime && agent.session ? await locate(runtime, agent.session) : null
    return file ? ((await stat(file).catch(() => null))?.mtimeMs ?? null) : null
  }

  async function read(agent: HostAgent): Promise<ContextReading> {
    const runtime = contextRuntime(agent.kind)
    if (!runtime) {
      return { state: 'unknown', reason: 'unsupported' }
    }
    if (!agent.session) {
      return { state: 'unknown', reason: 'no-session' }
    }
    const file = await locate(runtime, agent.session)
    if (!file) {
      return { state: 'unknown', reason: 'no-transcript' }
    }
    try {
      const { size, mtimeMs } = await stat(file)
      const stamp = `${size}:${mtimeMs}`
      const cached = readings.get(file)
      if (cached?.stamp === stamp) {
        return cached.reading
      }
      const reading = await readTail(runtime, file, size)
      readings.set(file, { stamp, reading })
      return reading
    } catch {
      return { state: 'unknown', reason: 'no-transcript' }
    }
  }

  return Object.assign(read, { activityAt })
}
