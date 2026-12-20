import type { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { ORCA_HOST_CREDENTIAL_ENV_KEYS } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS } from '../../../shared/automations/launch/automation-precheck'
import { sliceTailAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { decodeShellOutputTail } from '../../windows/windows-shell-output-decoding'

export type TailBuffer = { content: string; truncated: boolean }

export function appendTail(
  buffer: TailBuffer,
  chunk: string,
  maxChars = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
): TailBuffer {
  const content = `${buffer.content}${chunk}`
  if (content.length <= maxChars) {
    return { ...buffer, content }
  }
  return { content: sliceTailAtCodeUnitLimit(content, maxChars), truncated: true }
}

// Decode once at the end so characters split across chunks survive and cmd.exe messages can use its code page.
export function decodeByteTail(
  sink: ReturnType<typeof createOutputSink>,
  decode: (bytes: Buffer) => string,
  maxChars = MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
): TailBuffer {
  const truncated = sink.truncated()
  return appendTail(
    { content: '', truncated },
    decodeShellOutputTail(sink.buffer(), truncated, decode),
    maxChars
  )
}

/** Sensitive bot/connector/host credential env vars scrubbed from deliver-only precheck scripts (#70732). */
export const BOT_PRECHECK_SCRUBBED_ENV_KEYS = [
  'ORCA_BOT_TOKEN',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_AUTH_TOKEN',
  'ORCA_HOOK_TOKEN',
  'ORCA_CONNECTOR_TOKEN',
  'SLACK_TOKEN',
  'SLACK_BOT_TOKEN',
  'SLACK_USER_TOKEN',
  'SLACK_APP_TOKEN',
  ...ORCA_HOST_CREDENTIAL_ENV_KEYS
] as const

export function buildPrecheckEnv(
  baseEnv: NodeJS.ProcessEnv,
  scrubBotTokens: boolean,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (!scrubBotTokens) {
    return baseEnv
  }
  const caseInsensitive = platform === 'win32'
  const blocked = new Set<string>(
    BOT_PRECHECK_SCRUBBED_ENV_KEYS.map((key) => (caseInsensitive ? key.toUpperCase() : key))
  )
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const normalized = caseInsensitive ? key.toUpperCase() : key
    if (!blocked.has(normalized)) {
      clean[key] = value
    }
  }
  return clean
}
