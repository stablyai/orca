import type {
  RuntimeTerminalListResult,
  RuntimeTerminalRead,
  RuntimeTerminalSummary
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'

const DETACH_KEY = '\x1d'
const POLL_MS = 300

// Why: screen text and titles must never drive this terminal with their own escape sequences.
// oxlint-disable-next-line no-control-regex
const printable = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')

/** The only live agent, else the only live terminal. Never picks among several. */
export function pickAttachTarget({
  terminals,
  truncated
}: Pick<RuntimeTerminalListResult, 'terminals' | 'truncated'>): RuntimeTerminalSummary {
  if (truncated) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Too many terminals to be sure of one. Narrow it with --worktree or name one with --terminal'
    )
  }
  const live = terminals.filter(({ connected, verdict }) => connected && verdict !== 'exited')
  const agents = live.filter(({ agentIdentity }) => agentIdentity)
  const candidates = agents.length > 0 ? agents : live
  if (candidates.length > 1) {
    const list = candidates.map(({ handle, agentIdentity, paneTitle, title, worktreePath }) =>
      printable(
        ['', handle, agentIdentity ?? 'unknown', paneTitle || title, worktreePath]
          .filter((part) => part !== undefined && part !== null)
          .join('  ')
      )
    )
    throw new RuntimeClientError(
      'invalid_argument',
      [`${candidates.length} terminals run there. Name one with --terminal:`, ...list].join('\n')
    )
  }
  if (!candidates[0]) {
    throw new RuntimeClientError('selector_not_found', 'No agent terminal in that workspace')
  }
  return candidates[0]
}

export function renderAttachFrame(
  banner: string,
  tail: string[],
  columns: number,
  rows: number
): string {
  const header = `${banner}  |  typing goes to the agent  |  Ctrl-] stops watching`
  const lines = tail.slice(-Math.max(rows - 1, 1)).map(printable)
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
  const named = getOptionalStringFlagAllowingEmpty(flags, 'terminal')
  if (named !== undefined && flags.has('worktree')) {
    throw new RuntimeClientError('invalid_argument', 'Use --terminal or --worktree, not both')
  }
  // An empty value is a failed lookup in a script, not "any".
  if (named === '' || flags.get('worktree') === '') {
    throw new RuntimeClientError('invalid_argument', '--terminal and --worktree need a value')
  }
  const findTerminal = async (): Promise<string> => {
    const worktree = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const list = await client.call<RuntimeTerminalListResult>('terminal.list', { worktree })
    return pickAttachTarget(list.result).handle
  }
  const terminal = named ?? (await findTerminal())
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
