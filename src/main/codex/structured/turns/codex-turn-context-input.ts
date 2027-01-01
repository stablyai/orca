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
  host: Pick<CodexTurnHost, 'launchedCli' | 'modelProvider' | 'modelProviderDefaultEndpoint'>,
  { beside }: OutgoingAgentMessage
): Record<string, CodexContextEntry> | null {
  const version = host.launchedCli?.runningVersion
  // Codex sends untrusted context as a tool result without a call ID. Other providers and a
  // built-in `openai` pointed at another endpoint can reject every turn that replays it, so keep
  // the worker's words in the message there.
  if (
    !beside ||
    host.modelProvider !== 'openai' ||
    host.modelProviderDefaultEndpoint !== true ||
    !version ||
    !hasReachedAppVersion(version, MIN_VERSION)
  ) {
    return null
  }
  const { id, text, orca } = beside.mail
  const entries = (name: string, whole: string, entry: Omit<CodexContextEntry, 'value'>) =>
    Object.fromEntries(
      (whole.match(PARTS) ?? []).map((value, index): [string, CodexContextEntry] => [
        `${name}_${id}_${String(index + 1).padStart(2, '0')}`,
        { value, ...entry }
      ])
    )
  return {
    ...entries('orca_mail', text, { kind: 'untrusted', name: 'orca_mail' }),
    ...entries('orca_mail_note', orca, { kind: 'application' })
  }
}
