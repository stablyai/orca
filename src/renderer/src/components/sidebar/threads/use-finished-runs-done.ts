import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  AUTOMATIONS_CHANGED_EVENT,
  automationsChangedWindowDetail
} from '@/components/automations/events/automations-changed-window-event'
import type { AppState } from '@/store/types'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { activityThreadStatusId } from '../../activity/threads/activity-thread-presentation'
import type { useThreadHistory } from './thread-history'

const LOCAL = ''

/** Each computer's scheduled runs that ended well and nobody wrote in, by pane or chat. */
function useUntouchedRuns(statuses: RuntimeStatuses): ReadonlyMap<string, ReadonlySet<string>> {
  const [runs, setRuns] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map())
  const connected = [LOCAL, ...[...statuses].flatMap(([id, { status }]) => (status ? [id] : []))]
    .sort()
    .join('\n')
  const known = useRef(new Set<string>())
  useEffect(() => {
    const read = (id: string) =>
      void callRuntimeRpc<{ threads: string[] }>(
        id === LOCAL ? { kind: 'local' } : { kind: 'environment', environmentId: id },
        'automation.untouchedFinishedRuns',
        undefined,
        { background: true }
      ).then(
        ({ threads }) => setRuns((all) => new Map(all).set(id, new Set(threads))),
        // An older or unreachable computer names none, so its threads age as before.
        () => undefined
      )
    const ids = new Set(connected.split('\n'))
    const joined = [...ids].filter((id) => !known.current.has(id))
    known.current = ids
    joined.forEach(read)
    const onChanged = (event: Event) => {
      const { environmentId, reason } = automationsChangedWindowDetail(event)
      if (reason === 'run') {
        read(environmentId ?? LOCAL)
      }
    }
    window.addEventListener(AUTOMATIONS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(AUTOMATIONS_CHANGED_EVENT, onChanged)
  }, [connected])
  return runs
}

/** The pane in front of the person, also while the Threads list is folded. */
function frontPaneKey(state: AppState): string | undefined {
  const tab = selectFrontTab(state)
  if (tab?.contentType === 'agent-session') {
    return chatPaneKey(tab.entityId)
  }
  const leaf = tab ? state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId : null
  return tab && leaf && isTerminalLeafId(leaf) ? makePaneKey(tab.entityId, leaf) : undefined
}

/** Moves a scheduled run that ended well to Done, once, as soon as nobody is looking at it. */
export function useFinishedRunsDone(
  { ready, threads, closed, records, setDone }: ReturnType<typeof useThreadHistory>,
  statuses: RuntimeStatuses,
  selectedKey: string | undefined
) {
  const runs = useUntouchedRuns(statuses)
  // When each run's thread was last active as it ended; anything later is a person's own turn.
  const endedAt = useRef(new Map<string, number>())
  useEffect(() => {
    if (!ready || runs.size === 0) {
      return
    }
    const ended = [...runs.values()]
    for (const thread of [...threads, ...closed.threads]) {
      const record = records.get(thread.paneKey)
      // A choice of Done or Reopen outlives a reload; the run doesn't overrule it.
      if (!record || record.completionAt !== undefined || record.pendingClose) {
        continue
      }
      const key = record.chat ?? toHostSessionPaneKey(record.pane)
      if (!endedAt.current.has(key)) {
        // A terminal's failure is known only from its open thread.
        const endedWell = thread.saved ? !!record.chat : activityThreadStatusId(thread) === 'done'
        if (!endedWell || !ended.some((of) => of.has(key))) {
          continue
        }
        endedAt.current.set(key, record.at)
      }
      if (
        record.at <= endedAt.current.get(key)! &&
        thread.paneKey !== frontPaneKey(useAppStore.getState())
      ) {
        void setDone(thread.paneKey, true).catch(() => endedAt.current.set(key, -1))
      }
    }
  }, [ready, runs, threads, closed.threads, records, setDone, selectedKey])
}
