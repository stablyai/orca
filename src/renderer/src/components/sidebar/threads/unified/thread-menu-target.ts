import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { shallow } from '@/store/shallow'
import { hasNewMessage } from '../snooze/snooze-history'
import { hasNewWorkerRequests, needsUserSince, snoozeBaseline } from '../snooze/thread-snooze'
import type { SavedThread } from '../thread-record'
import { threadSurface } from '../thread-surface'
import { openThreadIndex, useUnifiedThreads } from './unified-threads-store'

/** A provider can first identify its session while the picker is open. */
function learnedProvider(before: SavedThread, row: SavedThread): boolean {
  return (
    !before.chat &&
    !row.chat &&
    (!before.provider || (before.provider === row.provider && before.key === row.key)) &&
    !!row.provider &&
    (!!before.turn || (!!before.provider && before.at > 0)) &&
    before.pane === row.pane &&
    before.host === row.host &&
    before.workspace === row.workspace &&
    before.agent === row.agent
  )
}

/** A menu can outlive the conversation that occupied its pane. */
export function captureThreadMenuTarget(paneKey: string) {
  const { actions, records } = useUnifiedThreads.getState()
  const before = records.get(paneKey)
  const surface = before && threadSurface(paneKey, before)
  const profile = useAppStore.getState().activeOrcaProfileId
  const readEntry = () => {
    const statuses = useAppStore.getState().agentStatusByPaneKey
    return statuses.get(paneKey) ?? statuses.projection.row(paneKey)?.entry
  }
  const entry = readEntry()
  const readThread = () => {
    const { threads, present } = useUnifiedThreads.getState()
    const thread = openThreadIndex(threads).get(paneKey)
    return thread && present(thread)
  }
  const opened = readThread()
  /** Work may finish or go on while a time is picked; a question or fault not seen yet may not hide. */
  function asksSinceOpened(row: SavedThread | undefined) {
    const thread = opened && row && readThread()
    return (
      !!thread &&
      (needsUserSince(thread, { ...row, ...snoozeBaseline(opened) }) ||
        hasNewWorkerRequests(opened.waitingWorkerRequests, thread.waitingWorkerRequests))
    )
  }
  function sameTurn(row: SavedThread | undefined, live: ReturnType<typeof readEntry>) {
    return (
      entry?.turnStartedAt === live?.turnStartedAt &&
      (!!entry?.turnStartedAt || entry?.stateStartedAt === live?.stateStartedAt) &&
      row?.turn === before?.turn &&
      (!!before?.turn || row?.at === before?.at)
    )
  }
  function sameTarget(
    row: SavedThread | undefined,
    live: ReturnType<typeof readEntry>,
    snooze: boolean
  ) {
    const sameSession =
      entry?.providerSession?.id === live?.providerSession?.id && row?.key === before?.key
    if (!snooze) {
      return sameSession
    }
    if (
      !before ||
      !row ||
      row.snoozeChangedAt !== before.snoozeChangedAt ||
      hasNewMessage(row, before) ||
      (live?.personSentAt ?? 0) > (entry?.personSentAt ?? before.sentAt ?? before.at)
    ) {
      return false
    }
    return (
      sameSession ||
      (before.chat &&
        before.chat === row.chat &&
        before.key === row.key &&
        !entry?.providerSession &&
        !!live?.providerSession) ||
      (learnedProvider(before, row) &&
        !entry?.providerSession &&
        (!live?.providerSession || live.providerSession.id === row.provider))
    )
  }
  function run(action: () => void, snooze = false) {
    const state = useUnifiedThreads.getState()
    const row = state.records.get(paneKey)
    const live = readEntry()
    if (
      !sameTarget(row, live, snooze) ||
      useAppStore.getState().activeOrcaProfileId !== profile ||
      state.actions !== actions ||
      !shallow(surface, row && threadSurface(paneKey, row)) ||
      (snooze ? asksSinceOpened(row) : !sameTurn(row, live)) ||
      row?.boundPane !== before?.boundPane ||
      row?.completionAt !== before?.completionAt
    ) {
      toast.error(translate('threads.changed', 'The thread changed. Try again.'))
      return
    }
    action()
  }
  return { run, snooze: (action: () => void) => run(action, true) }
}
