import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import type { OutgoingAgentMessage } from '#shared/agent-session/journal/agent-session-journal-types'
import type { CodexTurnHost } from './codex-structured-turn-contract'

const MIN_VERSION = '0.175.0'
// Codex cuts a value over 10,000 tokens of 4 bytes in its middle, so a longer one goes in parts.
const PARTS = /[^]{1,9999}(?:\n|$)|[^]{1,10000}/gu

type CodexContextEntry = { value: string; kind: 'untrusted' | 'application'; name?: string }

/** Worker mail where Codex keeps only the latest set through a compaction; it keeps every user
 *  message. Null: send it all as the message. */
export function codexTurnContext(
  host: Pick<CodexTurnHost, 'launchedCli'>,
  { beside }: OutgoingAgentMessage
): Record<string, CodexContextEntry> | null {
  const version = host.launchedCli?.runningVersion
  if (!beside || !version || !hasReachedAppVersion(version, MIN_VERSION)) {
    return null
  }
  const { id, text, rule } = beside.mail
  const parts = (text.match(PARTS) ?? []).map((value, index): [string, CodexContextEntry] => [
    `orca_mail_${id}_${String(index + 1).padStart(2, '0')}`,
    { value, kind: 'untrusted', name: 'orca_mail' }
  ])
  return {
    ...Object.fromEntries(parts),
    ...(rule ? { orca_mail_rule: { value: rule, kind: 'application' } } : {})
  }
}
