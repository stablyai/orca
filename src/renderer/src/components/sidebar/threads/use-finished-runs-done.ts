import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { shallow } from '@/store/shallow'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  AUTOMATIONS_CHANGED_EVENT,
  automationsChangedWindowDetail
} from '@/components/automations/events/automations-changed-window-event'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { activityThreadStatusId } from '../../activity/threads/activity-thread-presentation'
import type { useThreadHistory } from './thread-history'

const LOCAL = ''

type RunEnds = Record<string, number>

/** When each computer's scheduled runs ended well with nobody else writing in them, by pane or chat. */
function useRunEnds(statuses: RuntimeStatuses): ReadonlyMap<string, RunEnds> {
  const [ends, setEnds] = useState<ReadonlyMap<string, RunEnds>>(new Map())
  const connected = [LOCAL, ...[...statuses].flatMap(([id, { status }]) => (status ? [id] : []))]
    .sort()
    .join('\n')
  useEffect(() => {
    const read = (id: string) =>
      void callRuntimeRpc<{ ends: RunEnds }>(
        id === LOCAL ? { kind: 'local' } : { kind: 'environment', environmentId: id },
        'automation.runEnds',
        undefined,
        { background: true }
      ).then(
        (now) =>
          setEnds((all) =>
            shallow(all.get(id) ?? {}, now.ends) ? all : new Map(all).set(id, now.ends)
          ),
        // An older or unreachable computer names none, so its threads age as before.
        () => undefined
      )
    connected.split('\n').forEach(read)
    const onChanged = (event: Event) => {
      const { environmentId, reason } = automationsChangedWindowDetail(event)
      // Announced once per run, right after it ended.
      if (reason === 'usage') {
        read(environmentId ?? LOCAL)
      }
    }
    window.addEventListener(AUTOMATIONS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(AUTOMATIONS_CHANGED_EVENT, onChanged)
  }, [connected])
  return ends
}

/** Moves a scheduled run that ended well to Done, once, as soon as nobody is looking at it. */
export function useFinishedRunsDone(
  { ready, threads, closed, records, canEdit, setDone }: ReturnType<typeof useThreadHistory>,
  statuses: RuntimeStatuses,
  /** Whether the list is on screen; only then is the selected thread known. */
  shown: boolean,
  selectedKey: string | undefined
) {
  const ends = useRunEnds(statuses)
  const moved = useRef(new Set<string>())
  const move = useEffectEvent(() => {
    for (const thread of [...threads, ...closed.threads]) {
      const record = records.get(thread.paneKey)
      // A choice of Done or Reopen outlives a reload; the run doesn't overrule it.
      if (!record || record.completionAt !== undefined || record.pendingClose) {
        continue
      }
      const host = parseExecutionHostId(record.host)
      const end = ends.get(host?.kind === 'runtime' ? host.environmentId : LOCAL)?.[
        record.chat ?? toHostSessionPaneKey(record.pane)
      ]
      const run = `${record.key} ${end}`
      if (
        end !== undefined &&
        // Anything later is a person's own turn.
        record.at <= end &&
        activityThreadStatusId(thread) === 'done' &&
        thread.paneKey !== selectedKey &&
        canEdit(record.key) &&
        !moved.current.has(run)
      ) {
        moved.current.add(run)
        void setDone(thread.paneKey, true).catch(() => undefined)
      }
    }
  })
  useEffect(() => {
    if (ready && shown && ends.size > 0) {
      move()
    }
  }, [ready, shown, ends, threads, closed.threads, selectedKey])
}
