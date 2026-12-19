import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@topo/process-host'
import type { ProcessSpec } from '@topo/process-host/process-spec'
import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { currentWorkerEntryLayout } from '../../worker-threads/worker-thread-entry-path'
import { rustHelperBinaryCandidates } from '../../native-binaries/rust-helper-binary-candidates'

const CRATE_NAME = 'topo-desktop-agent'
const START_TIMEOUT_MS = 15_000
const COMMAND_TIMEOUT_MS = 30_000
const UNREADABLE_REPLY = 'The desktop agent returned an unreadable reply.'

/** `system` agents run under the Windows service and reach the lock screen and UAC prompts. */
export type DesktopAgentMode = 'user' | 'system'

export type DesktopAgentLease = {
  port: number
  password: string
  mode: DesktopAgentMode
  close: () => void
}

export type DesktopAgentSpawner = (spec: ProcessSpec) => ChildProcess

let binaryProbe: Promise<string | null> | null = null

/** The bundled agent, or null on builds without it. */
export function findDesktopAgentBinary(): Promise<string | null> {
  binaryProbe ??= (async () => {
    if (process.env.TOPO_DESKTOP_AGENT_BIN) {
      return process.env.TOPO_DESKTOP_AGENT_BIN
    }
    const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
    for (const candidate of rustHelperBinaryCandidates(
      CRATE_NAME,
      currentWorkerEntryLayout(__dirname)
    )) {
      try {
        await access(candidate, mode)
        return candidate
      } catch {
        // Try the next location.
      }
    }
    return null
  })()
  return binaryProbe
}

/** Starts a one-client VNC server on loopback; it exits when `close` ends its stdin. */
export function openDesktopAgent(
  binary: string,
  signal?: AbortSignal,
  spawnAgent: DesktopAgentSpawner = spawnProcess
): Promise<DesktopAgentLease> {
  const child = spawnAgent({ program: binary, args: ['open'], stdio: ['pipe', 'pipe', 'ignore'] })
  const close = (): void => {
    child.stdin?.end()
    // The agent exits on stdin EOF; this only covers a wedged one.
    setTimeout(() => child.exitCode === null && child.kill(), 5_000).unref()
  }
  return readFirstLine(child, START_TIMEOUT_MS, signal).then(
    (line) => {
      try {
        return { ...parseListening(line), close }
      } catch (error) {
        close()
        throw error
      }
    },
    (error: unknown) => {
      close()
      throw error
    }
  )
}

export type DesktopAgentServiceStatus = {
  installed: boolean
  running: boolean
  /** Null when the installed copy did not answer. */
  installedVersion: string | null
  version: string
}

/** Runs a one-shot agent command (`service-status`, `install-service-elevated`, ...). */
export async function runDesktopAgentCommand(
  binary: string,
  command: string,
  spawnAgent: DesktopAgentSpawner = spawnProcess
): Promise<Record<string, unknown>> {
  const child = spawnAgent({
    program: binary,
    args: [command],
    stdio: ['ignore', 'pipe', 'ignore']
  })
  // Elevated commands wait on the UAC prompt, so no timeout for those.
  const line = await readFirstLine(child, command.endsWith('-elevated') ? null : COMMAND_TIMEOUT_MS)
  return parseAgentReply(line)
}

export function parseServiceStatus(value: Record<string, unknown>): DesktopAgentServiceStatus {
  return {
    installed: value.installed === true,
    running: value.running === true,
    installedVersion: typeof value.installedVersion === 'string' ? value.installedVersion : null,
    version: typeof value.version === 'string' ? value.version : ''
  }
}

export function parseListening(line: string): {
  port: number
  password: string
  mode: DesktopAgentMode
} {
  const value = parseAgentReply(line)
  if (
    value.type !== 'listening' ||
    typeof value.port !== 'number' ||
    typeof value.password !== 'string'
  ) {
    throw new Error(UNREADABLE_REPLY)
  }
  return {
    port: value.port,
    password: value.password,
    mode: value.mode === 'system' ? 'system' : 'user'
  }
}

/** One JSON line from the agent; `{type: 'error'}` replies become thrown errors. */
function parseAgentReply(line: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    throw new Error(UNREADABLE_REPLY)
  }
  if (!isRecord(value)) {
    throw new Error(UNREADABLE_REPLY)
  }
  if (value.type === 'error') {
    throw new Error(typeof value.message === 'string' ? value.message : 'The desktop agent failed.')
  }
  return value
}

function readFirstLine(
  child: ChildProcess,
  timeoutMs: number | null,
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!child.stdout) {
      reject(new Error('The desktop agent has no output stream.'))
      return
    }
    const lines = createInterface({ input: child.stdout })
    const timer =
      timeoutMs === null
        ? null
        : setTimeout(() => finish(new Error('The desktop agent did not start in time.')), timeoutMs)
    const onAbort = (): void => finish(new Error('aborted'))
    const onExit = (code: number | null): void =>
      finish(new Error(`The desktop agent exited before it was ready (code ${code ?? 'signal'}).`))
    const onError = (error: Error): void => finish(error)
    const finish = (result: string | Error): void => {
      if (timer) {
        clearTimeout(timer)
      }
      signal?.removeEventListener('abort', onAbort)
      child.off('close', onExit)
      child.off('error', onError)
      lines.close()
      if (typeof result === 'string') {
        resolve(result)
      } else {
        reject(result)
      }
    }
    lines.once('line', (line) => finish(line))
    child.once('close', onExit)
    child.once('error', onError)
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
