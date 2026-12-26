import { createInterface } from 'node:readline'
import { spawnProcess } from '@orca/process-host'
import {
  CloudChatTurnError,
  type CloudChatTurnEnd,
  type CloudChatTurnErrorKind,
  type StartCloudChatTurn
} from '../bridge/cloud-chat-turn'

const STDERR_TAIL_CHARS = 2_000

export type CodexCloudEvent =
  | { kind: 'thread'; threadId: string }
  | { kind: 'turn-started' }
  | { kind: 'message'; id: string; text: string }
  | { kind: 'turn-completed' }
  | { kind: 'failed'; message: string }

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined
}

/** Reads one `codex exec --json` line; null for progress text and events Orca doesn't show. */
export function readCodexCloudEvent(line: string): CodexCloudEvent | null {
  let event: unknown
  try {
    event = JSON.parse(line)
  } catch {
    return null
  }
  const type = field(event, 'type')
  if (type === 'thread.started') {
    const threadId = field(event, 'thread_id')
    return typeof threadId === 'string' ? { kind: 'thread', threadId } : null
  }
  if (type === 'turn.started') {
    return { kind: 'turn-started' }
  }
  if (type === 'turn.completed') {
    return { kind: 'turn-completed' }
  }
  if (type === 'turn.failed' || type === 'error') {
    const message = field(event, 'message') ?? field(field(event, 'error'), 'message')
    return { kind: 'failed', message: typeof message === 'string' ? message : '' }
  }
  const item = type === 'item.completed' ? field(event, 'item') : undefined
  const id = field(item, 'id')
  const text = field(item, 'text')
  return field(item, 'type') === 'agent_message' &&
    typeof id === 'string' &&
    typeof text === 'string'
    ? { kind: 'message', id, text }
    : null
}

export function codexCloudArgs(threadId: string | null): string[] {
  // `-` reads the message from stdin, so it needs no quoting and stays out of process listings.
  return threadId
    ? ['exec', 'resume', '--cloud', '--json', threadId, '-']
    : ['exec', '--cloud', '--json', '-']
}

export function codexCloudFailureKind(message: string): CloudChatTurnErrorKind {
  if (/\balready has an active turn\b/i.test(message)) {
    return 'busy'
  }
  return /\bnot logged in\b|\bcodex login\b|\b401\b/i.test(message) ? 'signed-out' : 'failed'
}

export function startCodexCloudTurn(launch: {
  command: string
  prefixArgs: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
}): StartCloudChatTurn {
  return (input) => {
    const child = spawnProcess({
      program: launch.command,
      args: [...launch.prefixArgs, ...codexCloudArgs(input.threadId)],
      cwd: launch.cwd,
      env: launch.env,
      // Closing a chat ends the bridge's process group with SIGTERM, which would leave the cloud turn
      // running; in its own group the CLI gets the interrupt from `stop` instead.
      detached: true
    })
    let stopping = false
    let turnStarted = false
    let completed = false
    let failure = ''
    let stderr = ''
    const lines = createInterface({ input: child.stdout })
    const linesClosed = new Promise<void>((resolve) => lines.once('close', resolve))
    lines.on('line', (line) => {
      const event = readCodexCloudEvent(line)
      if (event?.kind === 'thread') {
        input.onThread(event.threadId)
      } else if (event?.kind === 'turn-started') {
        turnStarted = true
      } else if (event?.kind === 'message') {
        input.onMessage(event)
      } else if (event?.kind === 'turn-completed') {
        completed = true
      } else if (event?.kind === 'failed') {
        failure = event.message
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS)
    })
    // The exit reports a CLI that never read its message.
    child.stdin.on('error', () => undefined)
    child.stdin.end(input.text)

    const ended = new Promise<CloudChatTurnEnd>((resolve, reject) => {
      child.once('error', (error) => reject(new CloudChatTurnError('failed', error.message)))
      child.once('exit', () => {
        void linesClosed.then(() => {
          if (completed) {
            resolve('completed')
            return
          }
          const detail = failure || stderr.trim()
          const kind = codexCloudFailureKind(detail)
          if (stopping && kind === 'failed') {
            resolve('stopped')
            return
          }
          const unknownOutcome =
            'Codex stopped reporting before this turn finished. It may still be running in the cloud.'
          reject(
            new CloudChatTurnError(
              kind,
              [turnStarted && !failure ? unknownOutcome : '', detail]
                .filter(Boolean)
                .join('\n\n') || 'Codex ended without starting a cloud turn.'
            )
          )
        })
      })
    })
    return {
      ended,
      stop: () => {
        stopping = true
        // Codex passes an interrupt on to the cloud before it exits; a kill leaves the turn running.
        child.kill('SIGINT')
      }
    }
  }
}
