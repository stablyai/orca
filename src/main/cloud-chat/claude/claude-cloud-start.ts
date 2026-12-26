import { stripVTControlCharacters } from 'node:util'
import { spawn as spawnTerminal } from 'node-pty'
import { CloudChatTurnError, saysUsageLimit } from '../bridge/cloud-chat-turn'
import type { ClaudeCloudProgram } from './claude-cloud-events'
import { isClaudeCloudSessionId } from './claude-cloud-session-id'

const START_TIMEOUT_MS = 90_000
/** How long a prompt that needs a person may show before the start gives up on it. */
const PROMPT_GRACE_MS = 3_000
/** How long Claude Code may take to leave after it named the session. */
const LEAVE_GRACE_MS = 2_000
const OUTPUT_TAIL_CHARS = 20_000
const MAX_SAYS_CHARS = 600

const SESSION = /\bView:\s*https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)\?/
// Without spaces: the CLI draws its prompts word by word.
const PROMPT =
  /trustth(?:is|e)(?:folder|project|workspace|files)|doyoutrust|uploadthisrepository|enterto(?:confirm|continue)|(?:log|sign)in(?:to|with)|selectloginmethod/i
const SIGN_IN =
  /(?:log|sign)in(?:to|with)|selectloginmethod|notloggedin|pleaserun\/login|claude\.aisign-in|claudeauthlogin/i

// Keyboard-mode switches, which stripVTControlCharacters leaves half of behind.
// eslint-disable-next-line no-control-regex
const KEYBOARD_MODE = /\u001b\[[<>=][\d;]*[a-z]/g

const plain = (output: string): string =>
  stripVTControlCharacters(output.replace(KEYBOARD_MODE, ''))
const squeeze = (text: string): string => text.replace(/\s+/g, '')

export type ClaudeCloudStartScreen =
  | { kind: 'started'; sessionId: string }
  | { kind: 'prompt' }
  | { kind: 'waiting' }

export function readClaudeCloudStartScreen(output: string): ClaudeCloudStartScreen {
  const text = plain(output)
  const sessionId = SESSION.exec(text)?.[1]
  if (sessionId && isClaudeCloudSessionId(sessionId)) {
    return { kind: 'started', sessionId }
  }
  return PROMPT.test(squeeze(text)) ? { kind: 'prompt' } : { kind: 'waiting' }
}

/** The end of what the terminal shows, without the lines Claude Code draws around it. */
function lastWords(output: string): string {
  return plain(output)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]{3}/u.test(line))
    .slice(-8)
    .join('\n')
    .slice(-MAX_SAYS_CHARS)
}

/**
 * Starts a session on `goal` and resolves with its id. Claude Code only does this in a terminal, so
 * it gets one that nobody sees. It also only takes the goal as an argument, so until the command
 * ends, other accounts on this machine could read it from the process list: the first message, and
 * after a switch from the local agent the conversation that came along.
 *
 * A start that ends any other way is never repeated: the session may exist although its address was
 * not read.
 */
export async function startClaudeCloudSession(
  program: ClaudeCloudProgram & { cwd: string },
  goal: string,
  signal: AbortSignal
): Promise<string> {
  const terminal = spawnTerminal(
    program.command,
    [...program.prefixArgs, `--cloud=${goal}`],
    // Wide enough that the address is never cut in two.
    { cwd: program.cwd, env: { ...program.env, TERM: 'xterm-256color' }, cols: 400, rows: 50 }
  )
  return new Promise((resolve, reject) => {
    let output = ''
    let settled = false
    let promptTimer: NodeJS.Timeout | undefined
    let leaveTimer: NodeJS.Timeout | undefined
    const settle = (finish: () => void): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        clearTimeout(promptTimer)
        finish()
      }
    }
    const fail = (message: string): void =>
      settle(() => {
        const says = lastWords(output)
        const kind = SIGN_IN.test(squeeze(says))
          ? 'signed-out'
          : saysUsageLimit(says)
            ? 'usage-limit'
            : 'failed'
        reject(new CloudChatTurnError(kind, [message, says].filter(Boolean).join('\n\n')))
        terminal.kill()
      })
    const timer = setTimeout(
      () =>
        fail(
          'Claude did not say whether the cloud session started. Look on claude.ai/code before you send this again.'
        ),
      START_TIMEOUT_MS
    )
    signal.addEventListener('abort', () => fail('This start was stopped.'), { once: true })
    terminal.onData((chunk) => {
      output = (output + chunk).slice(-OUTPUT_TAIL_CHARS)
      const screen = readClaudeCloudStartScreen(output)
      if (screen.kind === 'started') {
        settle(() => {
          resolve(screen.sessionId)
          leaveTimer = setTimeout(() => terminal.kill(), LEAVE_GRACE_MS)
        })
      } else if (screen.kind === 'prompt') {
        promptTimer ??= setTimeout(
          () =>
            fail(
              'Claude has a question before it can start in the cloud. Run `claude` in a terminal in this folder, answer it, then send this again.'
            ),
          PROMPT_GRACE_MS
        )
      }
    })
    terminal.onExit(({ exitCode }) => {
      clearTimeout(leaveTimer)
      fail(
        exitCode === 0
          ? 'Claude ended without naming a cloud session. Look on claude.ai/code before you send this again.'
          : 'Claude could not start a cloud session.'
      )
    })
  })
}
