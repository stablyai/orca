import { useLayoutEffect, useRef } from 'react'
import type { useThreadHistory } from '../thread-history'
import type { DirectHosts, SavedThread } from '../thread-record'
import type { SnoozeCandidate } from './snooze-candidate'
import { phonePaneKey, replayThreadWakes, syncPhoneSnooze } from './thread-notification-sync'

function samePhoneSnooze(before: SavedThread | undefined, record: SavedThread): boolean {
  return (
    before?.host === record.host &&
    before.snoozeChangedAt === record.snoozeChangedAt &&
    before.snoozedUntil === record.snoozedUntil &&
    before.provider === record.provider &&
    before.snoozedPromptIds === record.snoozedPromptIds &&
    before.snoozedFault === record.snoozedFault &&
    before.snoozedWorkers === record.snoozedWorkers &&
    before.promptId === record.promptId &&
    (before.promptAt === undefined) === (record.promptAt === undefined) &&
    before.promptInteractionId === record.promptInteractionId &&
    before.sentAt === record.sentAt &&
    before.agent === record.agent
  )
}

/** Follow the effective choice, including restored threads, automatic wakes and failed saves. */
export function usePhoneSnoozes(
  profile: string | null,
  { ready, saving, openRecords, savedRows, savedRecord }: ReturnType<typeof useThreadHistory>,
  snoozed: readonly SnoozeCandidate[],
  directHosts?: DirectHosts
): void {
  const previous = useRef<{
    profile: string | null
    rows: readonly SnoozeCandidate[]
    saving: ReadonlySet<string>
    directHosts?: DirectHosts
  } | null>(null)
  useLayoutEffect(() => {
    if (ready && profile) {
      replayThreadWakes(profile)
    }
  }, [ready, profile])
  useLayoutEffect(() => {
    if (!ready) {
      previous.current = null
      return
    }
    const old = previous.current?.profile === profile ? previous.current : undefined
    if (old?.rows === snoozed && old.directHosts === directHosts && old.saving === saving) {
      return
    }
    const routes = directHosts ?? old?.directHosts
    // A chat can still run on its host while closed here. A pane may also leave during save.
    const completed = old?.saving ?? savedRows.keys()
    for (const key of completed) {
      if (saving.has(key)) {
        continue
      }
      const saved = savedRecord(key)
      if (
        saved &&
        (old || saved.chat) &&
        !saved.deleted &&
        (saved.snoozedUntil ?? 0) > Date.now() &&
        !openRecords.has(saved.boundPane ?? saved.pane)
      ) {
        syncPhoneSnooze(profile, saved, true, routes)
      }
    }
    // Never put an uncommitted revision on the wire. It could arrive after its rollback.
    const rows = saving.size
      ? [
          ...snoozed.filter((item) => !saving.has(item.record.key)),
          ...(old?.rows.filter((item) => saving.has(item.record.key)) ?? [])
        ]
      : snoozed
    const prior = new Map(old?.rows.map((item) => [phonePaneKey(item.record, routes), item]))
    for (const { record } of rows) {
      const paneKey = phonePaneKey(record, routes)
      const before = prior.get(paneKey)?.record
      prior.delete(paneKey)
      if (samePhoneSnooze(before, record)) {
        continue
      }
      syncPhoneSnooze(profile, record, true, routes)
    }
    for (const { record } of prior.values()) {
      // Losing a workspace or disconnecting a pane does not wake its saved thread.
      if (openRecords.has(record.boundPane ?? record.pane)) {
        syncPhoneSnooze(profile, record, false, routes)
      }
    }
    previous.current = { profile, rows, saving, directHosts }
  }, [profile, ready, saving, snoozed, openRecords, directHosts, savedRows, savedRecord])
}
