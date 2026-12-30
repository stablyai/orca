import { translate } from '../i18n/mobile-i18n'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  toAutomationOwnerPrecondition,
  type AutomationOwnerPrecondition
} from '../../../src/shared/automations/ownership/automation-owner-precondition'
import { compareAutomationRunsNewestFirst } from '../../../src/shared/automations/history/automation-run-cursor'
import { automationRunsRead } from './automation-operations'
import { automationErrorMessage } from './automation-error'
import {
  dropReadTap,
  noteReadTap,
  PollRefusedError,
  readAfterTap,
  useReadTap
} from './automation-read-tap'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'

export type AutomationRunScope = {
  automationId: string
  expectedOwner: AutomationOwnerPrecondition
} | null
/** One automation's runs, read only while it still has the owner it was listed with. */
export const automationRunScope = (row: MobileAutomationRow): NonNullable<AutomationRunScope> => ({
  automationId: row.automation.id,
  expectedOwner: toAutomationOwnerPrecondition(row.item.selector)
})
/** Writes to one automation, refused if its owner changed since it was listed. */
export const automationOwnedBy = (row: MobileAutomationRow) => ({
  id: row.automation.id,
  expectedOwner: toAutomationOwnerPrecondition(row.item.selector)
})
const GLOBAL_SCOPE = 'global'
type History = {
  ids: string[]
  cursor: string | null
  loaded: boolean
  selectionId?: string
  // An unreadable run may be the selection, so these ids can't show it left history.
  unreadable?: boolean
}

export function useAutomationRuns(
  client: RpcClient | null,
  query: AutomationRunScope,
  revision: number,
  connected: boolean,
  selected?: MobileAutomationRun,
  observing = true,
  /** Changes when the user opens this list; null when the app opened it by itself. */
  tap: string | null = ''
) {
  const records = useRef(new Map<string, MobileAutomationRun>())
  const histories = useRef(new Map<string, History>())
  const [, render] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const epoch = useRef(0)
  const lock = useRef(false)
  const pending = useRef(false)
  // The read under way and any queued behind it, for a refresh that waits on both.
  const reading = useRef<Promise<void>>(Promise.resolve())
  const key = query ? JSON.stringify(query) : GLOBAL_SCOPE
  const tapKey = useId()
  useReadTap(tapKey, tap === null && !selected ? null : `${tap}\n${key}\n${selected?.id}`)
  const observation = useRef(observing)
  const scope = useRef(query)
  const selection = useRef(selected)
  const history: History = histories.current.get(key) ?? { ids: [], cursor: null, loaded: false }
  useLayoutEffect(() => {
    observation.current = observing
    scope.current = query
    selection.current = selected
    histories.current.set(key, history)
    if (selected && !records.current.has(selected.id)) {
      records.current.set(selected.id, selected)
    }
  })

  const load = useCallback(
    async function read(next?: string): Promise<void> {
      if (!observation.current || !client || client.getState() !== 'connected') {
        return
      }
      if (lock.current) {
        if (!next) {
          pending.current = true
        }
        return reading.current
      }
      lock.current = true
      let finish = () => {}
      reading.current = new Promise((resolve) => {
        finish = resolve
      })
      setLoading(true)
      const at = epoch.current
      const generation = client.getGeneration?.()
      const requestScope = scope.current
      const selectedRun = selection.current
      const current = () =>
        at === epoch.current &&
        generation === client.getGeneration?.() &&
        client.getState() === 'connected'
      const state: History = histories.current.get(key) ?? { ids: [], cursor: null, loaded: false }
      const oldest = state.ids.at(-1)
      const boundaries = [oldest ? records.current.get(oldest) : undefined, selectedRun].filter(
        (run): run is MobileAutomationRun => !!run
      )
      const boundary = boundaries.sort(compareAutomationRunsNewestFirst).at(-1)
      const ids = new Set(next ? state.ids : [])
      let cursor = next
      let unreadable = next ? !!state.unreadable : false
      try {
        for (;;) {
          if (!observation.current) {
            return
          }
          const params = {
            limit: 30,
            preview: true,
            ...requestScope,
            ...(cursor ? { cursor } : {})
          }
          const page = await readAfterTap(client, tapKey, (options) =>
            automationRunsRead.request(client, params, options).then(automationRunsRead.interpret)
          )
          if (!current()) {
            return
          }
          unreadable ||= page.unreadableRuns > 0
          for (const run of page.runs) {
            records.current.set(run.id, run)
            ids.add(run.id)
          }
          render((value) => value + 1)
          cursor = page.nextCursor ?? undefined
          const last = page.runs.at(-1)
          if (
            next ||
            !cursor ||
            !boundary ||
            (last && compareAutomationRunsNewestFirst(last, boundary) >= 0)
          ) {
            break
          }
        }
        histories.current.set(key, {
          ids: [...ids],
          cursor: cursor ?? null,
          loaded: true,
          selectionId: selectedRun?.id,
          unreadable
        })
        const retained = new Set([...histories.current.values()].flatMap((entry) => entry.ids))
        if (selection.current) {
          retained.add(selection.current.id)
        }
        for (const id of records.current.keys()) {
          if (!retained.has(id)) {
            records.current.delete(id)
          }
        }
        setError(null)
      } catch (failure) {
        if (current() && !(state.loaded && failure instanceof PollRefusedError)) {
          setError(automationErrorMessage(failure, translate))
        }
      } finally {
        if (at === epoch.current) {
          lock.current = false
          setLoading(false)
          render((value) => value + 1)
          if (pending.current) {
            pending.current = false
            await read()
          }
        }
        finish()
      }
    },
    [client, key, tapKey]
  )
  useEffect(() => {
    epoch.current++
    lock.current = false
    pending.current = false
    setError(null)
    return () => {
      epoch.current++
      lock.current = false
    }
  }, [client, key, connected])
  useEffect(() => {
    // A tap made offline must not start a stopped server once the phone reconnects.
    if (client && client.getState() !== 'connected') {
      dropReadTap(tapKey)
    }
    if (connected && observing) {
      void load()
    }
  }, [client, tapKey, load, connected, observing, revision, selected?.id])
  return {
    runs: history.ids.flatMap((id) => {
      const run = records.current.get(id)
      return run ? [run] : []
    }),
    selected: selected ? (records.current.get(selected.id) ?? selected) : undefined,
    unavailable:
      !!selected &&
      !loading &&
      !error &&
      history.loaded &&
      history.selectionId === selected.id &&
      !history.unreadable &&
      !history.ids.includes(selected.id),
    cursor: history.cursor,
    loading: connected && loading,
    /** A read landed, so an empty list is empty and not unread. */
    loaded: history.loaded,
    error,
    loadMore: () => {
      if (history.cursor) {
        noteReadTap(tapKey)
        void load(history.cursor)
      }
    },
    reload: () => {
      noteReadTap(tapKey)
      return load()
    },
    /** The scope these runs were listed under; its owner fences full-row reads. */
    scope: query
  }
}
export type AutomationRunObservation = ReturnType<typeof useAutomationRuns>
