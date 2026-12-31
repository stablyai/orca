import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import type { OutgoingAgentMessage } from '#shared/agent-session/journal/agent-session-journal-types'
import type { CodexTurnHost } from './codex-structured-turn-contract'

const MIN_VERSION = '0.175.0'
// Codex cuts a value over 10,000 tokens of 4 bytes in its middle, so a longer one goes in parts.
const PARTS = /[^]{1,10000}(?:\n|$)|[^]{1,10000}/gu

export type CodexContextEntry = { value: string; kind: 'untrusted' | 'application'; name?: string }

/** What Orca adds, where Codex keeps only the latest set through a compaction; every user message
 *  it keeps. A set replaces the one before it, so mail no finished turn has read goes along again:
 *  Codex skips an entry it already has. Null: send it all as the message. */
export function codexTurnContext(
  host: Pick<CodexTurnHost, 'launchedCli' | 'unreadMail'>,
  { beside }: OutgoingAgentMessage
): Record<string, CodexContextEntry> | null {
  const version = host.launchedCli?.runningVersion
  if (!beside || !version || !hasReachedAppVersion(version, MIN_VERSION)) {
    return null
  }
  const entries = (name: string, text = '', kind: CodexContextEntry['kind'] = 'untrusted') =>
    Object.fromEntries(
      (text.match(PARTS) ?? []).map((value, index) => [
        `${name}_${String(index + 1).padStart(2, '0')}`,
        { value, kind, ...(kind === 'untrusted' ? { name: name.replace(/_msg_.*/, '') } : {}) }
      ])
    )
  if (beside.mail) {
    const { id, text } = beside.mail
    host.unreadMail = new Map([...(host.unreadMail ?? []), [id, entries(`orca_mail_${id}`, text)]])
  }
  return Object.assign(
    entries('orca_soul', beside.soul, 'application'),
    entries('orca_notes', beside.notes),
    ...(host.unreadMail?.values() ?? [])
  )
}

/** Mail Codex declined was never recorded there. */
export function forgetCodexMail(
  host: Pick<CodexTurnHost, 'unreadMail'>,
  { beside }: OutgoingAgentMessage
): void {
  host.unreadMail = new Map([...(host.unreadMail ?? [])].filter(([id]) => id !== beside?.mail?.id))
}
