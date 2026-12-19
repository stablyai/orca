import type {
  RuntimeTerminalListResult,
  RuntimeTerminalRead,
  RuntimeTerminalSummary
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'

const DETACH_KEY = '\x1d'
const POLL_MS = 300

export function pickAttachTarget(
  terminals: RuntimeTerminalSummary[]
): RuntimeTerminalSummary | undefined {
  const rank = (t: RuntimeTerminalSummary): number =>
    (t.connected ? 2 : 0) + (t.agentIdentity ? 1 : 0)
  return [...terminals].sort(
    (a, b) => rank(b) - rank(a) || (b.lastOutputAt ?? 0) - (a.lastOutputAt ?? 0)
  )[0]
}

export function renderAttachFrame(
  banner: string,
  tail: string[],
  columns: number,
  rows: number
): string {
  const header = `${banner}  |  typing goes to the agent  |  Ctrl-] stops watching`
  const lines = tail.slice(-Math.max(rows - 1, 1)).map((line) =>
    // Why: screen text must never drive this terminal with its own escape sequences.
    // oxlint-disable-next-line no-control-regex
    line.replace(/[\x00-\x1f\x7f-\x9f]/g, '')
  )
  const bar = header.slice(0, columns).padEnd(columns)
  return `\x1b[H\x1b[2J\x1b[7m${bar}\x1b[0m\r\n${lines.join('\r\n')}`
}

export const terminalAttachHandler: CommandHandler = async ({ flags, client, cwd }) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new RuntimeClientError(
      'invalid_argument',
      'terminal attach needs an interactive terminal'
    )
  }
  const worktree = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
  const list = await client.call<RuntimeTerminalListResult>('terminal.list', { worktree })
  const target = pickAttachTarget(list.result.terminals)
  if (!target) {
    throw new RuntimeClientError('selector_not_found', 'No agent terminal in that workspace')
  }
  const terminal = target.handle
  const banner = getOptionalStringFlag(flags, 'banner') ?? 'Running on another machine'

  let done = false
  let pending = ''
  let sending: Promise<void> = Promise.resolve()
  let failure = ''
  let wake = (): void => {}
  const stop = (reason = ''): void => {
    done = true
    failure ||= reason
    wake()
  }
  const flush = async (): Promise<void> => {
    const text = pending
    pending = ''
    if (text) {
      await client.call('terminal.send', { terminal, text })
    }
  }
  const onInput = (chunk: string): void => {
    const detach = chunk.indexOf(DETACH_KEY)
    pending += detach === -1 ? chunk : chunk.slice(0, detach)
    // Chained so keystrokes arrive in order.
    sending = sending.then(flush).catch((error) => stop(String(error.message ?? error)))
    if (detach !== -1) {
      stop()
    }
  }

  process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', onInput)
  // Alternate screen, no autowrap, bracketed paste.
  process.stdout.write('\x1b[?1049h\x1b[?7l\x1b[?2004h')
  try {
    let last = ''
    while (!done) {
      const read = await client.call<{ terminal: RuntimeTerminalRead }>('terminal.read', {
        terminal,
        screen: true
      })
      const { tail, status } = read.result.terminal
      const frame = renderAttachFrame(banner, tail, process.stdout.columns, process.stdout.rows)
      if (frame !== last) {
        process.stdout.write(frame)
        last = frame
      }
      if (status === 'exited') {
        stop('The agent terminal has exited.')
      }
      if (!done) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, POLL_MS)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
    }
    await sending
  } finally {
    process.stdin.off('data', onInput)
    process.stdin.setRawMode(false)
    process.stdin.pause()
    process.stdout.write('\x1b[?2004l\x1b[?7h\x1b[?1049l')
  }
  if (failure) {
    console.log(failure)
  }
}
