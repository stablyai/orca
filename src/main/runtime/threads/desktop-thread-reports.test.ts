import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { ThreadsReport } from '#shared/rpc-contract/threads/threads-params'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { acceptDesktopReport } from './desktop-thread-reports'
import { ThreadRecordStore } from './thread-record-store'

const NOW = 1_800_000_000_000
const thread = {
  workspace: 'repo::/work/a',
  agent: 'claude',
  provider: 'session-1',
  pane: 'tab-1:leaf-1'
}
const last = { title: 'Fix it', at: NOW - 5000, turn: NOW - 6000 }

let ui: Partial<PersistedUIState>
let store: ThreadRecordStore
let row: AgentStatusIpcPayload | undefined

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  ui = {}
  row = undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record store reads only these members.
  const runtimeStore = {
    getActivityMarkRecords: () => ui,
    updateUI: (updates) => {
      ui = { ...ui, ...updates }
    }
  } as Partial<RuntimeStore> as RuntimeStore
  store = new ThreadRecordStore({ store: runtimeStore, requireStore: () => runtimeStore })
})

afterEach(() => {
  vi.useRealTimers()
})

function report(fields: Partial<ThreadsReport[number]>) {
  acceptDesktopReport([{ ...thread, ...fields }], {
    store,
    keeps: () => true,
    rowOf: () => row,
    keepLook: () => {}
  })
  return Object.values(store.records())[0]
}

describe('threads a desktop reports', () => {
  it('keeps a deleted thread deleted over the old copy of another desktop', () => {
    report({ choice: { state: 'deleted', at: NOW - 3000, turn: last.turn } })
    // It never heard of the delete, and marked its copy done since.
    const kept = report({ last, choice: { state: 'done', at: NOW - 1000, turn: last.turn } })
    expect(kept?.choice?.state).toBe('deleted')
    expect(kept?.last).toBeUndefined()
    // Unless the person opened it again after the delete.
    const reopened = { state: 'open' as const, at: NOW - 500, reopened: true as const }
    expect(report({ choice: reopened })?.choice).toEqual({ state: 'open', at: NOW - 500 })
    // A desktop that was away since before then still tells of its own older delete.
    const late = report({ choice: { state: 'deleted', at: NOW - 2000, turn: last.turn } })
    expect(late?.choice?.state).toBe('open')
  })

  it('brings a deleted thread back once it was used again', () => {
    report({ choice: { state: 'deleted', at: NOW - 4000, turn: last.turn } })
    // Deleted once more on a desktop that missed the last turn; a third still has the thread.
    report({ choice: { state: 'deleted', at: NOW - 3000, turn: last.turn - 1000 } })
    // Its window dated that turn itself.
    const seen = { ...last, turn: last.turn + 500 }
    expect(report({ last: seen })?.choice?.state).toBe('deleted')
    const used = report({ last: { ...last, at: NOW - 1000, turn: NOW - 2000 } })
    expect(used?.last?.at).toBe(NOW - 1000)
    // The name of a tab whose agent has not started is no name for it.
    const unnamed = { title: 'Terminal 2', at: NOW - 500, turn: NOW - 2000 }
    expect(report({ last: unnamed })?.last).toMatchObject({ title: 'Fix it', at: NOW - 500 })
  })

  it('does not take back a thread whose delete was dropped to make room', () => {
    ui = { threadRecordsFloor: NOW - 3000 }
    expect(report({ last })).toBeUndefined()
    // Marked done just now on a computer that never heard of the delete.
    expect(report({ last, choice: { state: 'done', at: NOW, turn: last.turn } })).toBeUndefined()
    expect(report({ last: { ...last, at: NOW - 2000 } })?.last?.title).toBe('Fix it')
  })

  it('does not swap two old open threads for ever when it has no room for both', () => {
    ui = { threadRecordsFloor: NOW - 3000 }
    row = {
      paneKey: thread.pane,
      connectionId: null,
      state: 'done',
      prompt: 'Fix it',
      receivedAt: NOW,
      stateStartedAt: last.at,
      turnStartedAt: last.turn
    }
    const done = { state: 'done' as const, at: NOW - 3000, turn: last.turn }
    expect(report({ last, choice: done })).toBeUndefined()
    expect(report({ last, choice: { ...done, at: NOW - 1000 } })?.choice?.state).toBe('done')
  })

  it('ends a snooze that the desktop ended, and keeps when', () => {
    report({ last, snooze: { until: NOW + 60_000, setAt: NOW - 3000 } })
    report({ snooze: { endedAt: NOW - 4000 } })
    expect(store.savedSnooze(thread)?.row).toMatchObject({ until: NOW + 60_000, agent: 'claude' })
    vi.setSystemTime(NOW + 1000)
    report({ snooze: { endedAt: NOW + 500, seen: true } })
    expect(store.savedSnooze(thread)?.row).toMatchObject({ cleared: true, returnedAt: NOW + 500 })
    // A computer that was away marked it done before the person woke it.
    const done = { state: 'done' as const, at: NOW + 400, turn: last.turn }
    expect(report({ choice: done })?.choice).toBeUndefined()
  })

  it('keeps a thread done whose snooze ended by itself after that', () => {
    report({ last, snooze: { until: NOW + 60_000, setAt: NOW - 3000 } })
    vi.setSystemTime(NOW + 90_000)
    const done = { state: 'done' as const, at: NOW + 1000, turn: last.turn }
    expect(report({ choice: done })?.choice?.state).toBe('done')
    // Nor does a late word of that end bring it back.
    const later = report({ choice: { ...done, at: NOW + 61_000 } })
    expect(later?.choice?.at).toBe(NOW + 61_000)
    report({ snooze: { endedAt: NOW + 60_000 } })
    report({ snooze: { endedAt: NOW + 62_000 } })
    expect(store.savedSnooze(thread)?.row.returnedAt).toBeUndefined()
  })

  it('does not mark a thread done that went on since', () => {
    report({ last })
    row = {
      paneKey: thread.pane,
      connectionId: null,
      state: 'done',
      prompt: 'More',
      receivedAt: NOW,
      stateStartedAt: NOW,
      turnStartedAt: NOW - 500
    }
    const choice = { state: 'done' as const, at: NOW - 100, turn: last.turn }
    expect(report({ choice })?.choice).toBeUndefined()
    // A delete stands: nothing happened after it.
    const resumed = 'tab-2:leaf-2'
    row = { ...row, paneKey: resumed }
    // Opened there since: the end of that agent brings it back.
    const deleted = { ...choice, state: 'deleted' as const }
    expect(report({ choice: deleted })?.pane).toBe(thread.pane)
    // Deleted there: a delete left in another pane would end with that agent.
    const there = report({ choice: { ...deleted, at: NOW - 50 }, pane: resumed })
    expect(there).toMatchObject({ choice: { state: 'deleted' }, pane: resumed })
  })
})
