import { runProcess } from '@orca/process-host'
import { CloudChatTurnError } from '../bridge/cloud-chat-turn'
import { jsonField, parseCliJson } from '../bridge/cloud-cli-json'
import type { ClaudeCloudProgram } from './claude-cloud-events'

const SEND_TIMEOUT_MS = 60_000
const MAX_SAYS_CHARS = 600
const SIGNED_OUT = /\bnot logged in\b|\/login\b|\bsign in\b|\b401\b/i

export function claudeCloudFailure(message: string, says: string): CloudChatTurnError {
  return new CloudChatTurnError(
    SIGNED_OUT.test(says) ? 'signed-out' : 'failed',
    [message, says.trim().slice(-MAX_SAYS_CHARS)].filter(Boolean).join('\n\n')
  )
}

function confirms(stdout: string, sessionId: string): boolean {
  const receipt = parseCliJson(stdout)
  return jsonField(receipt, 'ok') === true && jsonField(receipt, 'session_id') === sessionId
}

/** Adds a message to a session. Never repeated on its own: a lost answer may still mean it arrived. */
export async function sendToClaudeCloudSession(
  program: ClaudeCloudProgram & { cwd: string },
  sessionId: string,
  text: string,
  signal: AbortSignal
): Promise<void> {
  const result = await runProcess({
    program: program.command,
    args: [...program.prefixArgs, '-p', '--cloud', sessionId, '--output-format', 'json'],
    cwd: program.cwd,
    env: program.env,
    // Through stdin, so the message needs no quoting and stays out of process listings.
    input: text,
    timeoutMs: SEND_TIMEOUT_MS,
    signal
  })
  if (confirms(result.stdout, sessionId)) {
    return
  }
  const says = result.stderr || result.stdout
  throw claudeCloudFailure(
    result.timedOut || result.code === 0
      ? 'Claude did not confirm this message. It may still have arrived, so look on claude.ai/code before you send it again.'
      : 'Claude did not take this message.',
    says
  )
}
