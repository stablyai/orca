import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ThreadClose } from './close-thread-pane'
import { ThreadChanges, type LocatedThread } from './thread-changes'
import { ThreadRecordStore } from './thread-record-store'

const thread = {
  workspace: 'repo::/work/a',
  agent: 'claude',
  provider: 'session-1',
  pane: 'tab-1:leaf-1'
}
const id = 'thread'
const NOW = 1_800_000_000_000

let ui: Partial<PersistedUIState>
let store: ThreadRecordStore
let row: AgentStatusIpcPayload
let running: boolean
let located: LocatedThread | undefined
let close: () => Promise<ThreadClose>
let changes: ThreadChanges

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  ui = {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record store reads only these members.
  const runtimeStore = {
    getActivityMarkRecords: () => ui,
    updateUI: (updates) => {
      ui = { ...ui, ...updates }
    }
  } as Partial<RuntimeStore> as RuntimeStore
  store = new ThreadRecordStore({ store: runtimeStore, requireStore: () => runtimeStore })
  row = {
    paneKey: thread.pane,
    worktreeId: thread.workspace,
    connectionId: null,
    state: 'done',
    prompt: 'Fix it',
    agentType: 'claude',
    receivedAt: 20,
    stateStartedAt: 20,
    turnStartedAt: 10
  }
  running = false
  located = undefined
  close = async () => 'skipped'
  changes = new ThreadChanges({
    store,
    locate: () => located ?? { thread, row, running, hasTab: true },
    close: () => close(),
    markRead: () => {},
    keepLook: () => {},
    forgetResumes: () => {},
    workerQuestions: () => []
  })
})

afterEach(() => {
  vi.useRealTimers()
})

const choice = () => Object.values(store.records())[0]?.choice?.state

describe('thread changes', () => {
  it('undoes Done with the snooze it ended', async () => {
    await changes.change({ id, action: 'snooze', forMs: 60_000 })
    const snoozed = store.savedSnooze(thread)?.row
    const { change } = await changes.change({ id, action: 'done' })
    expect(choice()).toBe('done')
    expect(store.savedSnooze(thread)?.row).toMatchObject({ cleared: true })

    await changes.change({ id, action: 'undo', expect: change })
    expect(choice()).toBe('open')
    expect(store.savedSnooze(thread)?.row).toMatchObject({
      agent: 'claude',
      until: snoozed?.until
    })
  })

  it('refuses to undo over a newer choice, a newer turn, or a delete', async () => {
    const { change } = await changes.change({ id, action: 'done' })
    await changes.change({ id, action: 'reopen' })
    await expect(changes.change({ id, action: 'undo', expect: change })).rejects.toThrow(
      'thread_changed'
    )
    const again = await changes.change({ id, action: 'done' })
    row = { ...row, turnStartedAt: 30 }
    await expect(changes.change({ id, action: 'undo', expect: again.change })).rejects.toThrow(
      'thread_changed'
    )
    close = async () => 'closed'
    const deleted = await changes.change({ id, action: 'delete' })
    await expect(changes.change({ id, action: 'undo', expect: deleted.change })).rejects.toThrow(
      'thread_changed'
    )
  })

  it('refuses to undo Done over a turn that began while its tab was closing', async () => {
    close = async () => {
      row = { ...row, turnStartedAt: NOW + 1 }
      changes.noteTurn(thread, NOW + 1)
      return 'skipped'
    }
    const { change } = await changes.change({ id, action: 'done' })
    await expect(changes.change({ id, action: 'undo', expect: change })).rejects.toThrow(
      'thread_changed'
    )
  })

  it('ends a snooze that a desktop set after Done', async () => {
    await changes.change({ id, action: 'done' })
    store.saveSnooze(thread, true, { ...thread, until: NOW + 60_000, sentAt: 0 })
    await changes.change({ id, action: 'done' })
    expect(store.savedSnooze(thread)?.row).toMatchObject({ cleared: true })
  })

  it('undoes a snooze on a thread that was done some turns ago', async () => {
    await changes.change({ id, action: 'done' })
    changes.noteTurn(thread, NOW + 500)
    row = { ...row, turnStartedAt: NOW + 1000 }
    const { change } = await changes.change({ id, action: 'snooze', forMs: 60_000 })
    await changes.change({ id, action: 'undo', expect: change })
    expect(store.savedSnooze(thread)?.row).toMatchObject({ cleared: true })
  })

  it('refuses to undo over a change made by another device', async () => {
    await changes.change({ id, action: 'snooze', forMs: 60_000 })
    const { change } = await changes.change({ id, action: 'wake' })
    await changes.change({ id, action: 'done' })
    await expect(changes.change({ id, action: 'undo', expect: change })).rejects.toThrow(
      'thread_changed'
    )
    expect(choice()).toBe('done')
  })

  it('refuses to undo a wake once a new turn began, though nothing was chosen', async () => {
    await changes.change({ id, action: 'snooze', forMs: 60_000 })
    const { change } = await changes.change({ id, action: 'wake' })
    changes.noteTurn(thread, NOW + 1)
    await expect(changes.change({ id, action: 'undo', expect: change })).rejects.toThrow(
      'thread_changed'
    )
  })

  it('does not bring Done back once a chat, whose idle row names no turn, has worked', async () => {
    await changes.change({ id, action: 'done' })
    changes.noteTurn(thread, 30)
    changes.noteTurn(thread, undefined)
    expect(choice()).toBe('open')
  })

  it('never restores a delete', async () => {
    close = async () => 'closed'
    await changes.change({ id, action: 'delete' })
    // Resumed from history on a computer, then worked on.
    changes.noteTurn(thread, NOW + 1000)
    row = { ...row, turnStartedAt: NOW + 1000 }
    const { change } = await changes.change({ id, action: 'done' })
    await changes.change({ id, action: 'undo', expect: change })
    expect(choice()).toBe('open')
  })

  it('keeps a closed thread apart from the session now in its pane', async () => {
    await changes.change({ id, action: 'snooze', forMs: 60_000 })
    const live = store.savedSnooze(thread)
    const closed = { ...thread, provider: 'session-0' }
    located = { thread: closed, running: false, hasTab: false }
    expect(store.savedSnooze(closed)).toBeUndefined()
    await changes.change({ id, action: 'snooze', forMs: 1000 })
    await changes.change({ id, action: 'done' })
    expect(store.savedSnooze(thread)).toEqual(live)
  })

  it('leaves everything as it was when the tab cannot close', async () => {
    close = async () => 'failed'
    await expect(changes.change({ id, action: 'done' })).rejects.toThrow('thread_close_failed')
    expect(choice()).toBe('open')
    await expect(changes.change({ id, action: 'delete' })).rejects.toThrow('thread_close_failed')
    expect(choice()).toBe('open')
  })

  it('refuses Done while it runs', async () => {
    running = true
    await expect(changes.change({ id, action: 'done' })).rejects.toThrow('thread_running')
    expect(store.records()).toEqual({})
  })

  it('retires a terminal row whose conversation a chat took over', () => {
    const chat = {
      workspace: thread.workspace,
      agent: 'claude',
      chat: 'chat-1',
      pane: 'chat:chat-1'
    }
    store.put({ ...thread, last: { title: 'Terminal', at: 10 } })
    store.saveSnooze(thread, false, { ...thread, until: NOW + 60_000, sentAt: 0 })
    store.put({ ...chat, last: { title: 'Chat', at: 20 } })
    changes.dropAdoptedTerminals((record) => record.provider === thread.provider)

    const records = Object.values(store.records())
    const terminal = records.find((record) => !record.chat)
    expect(terminal?.choice).toMatchObject({ state: 'deleted' })
    expect(terminal?.last).toBeUndefined()
    expect(store.savedSnooze(thread)?.row).toMatchObject({ cleared: true })
    const saved = records.find((record) => record.chat)
    expect(saved?.choice).toBeUndefined()
    expect(saved?.last).toMatchObject({ title: 'Chat' })
  })

  it('leaves a terminal row alone when no chat holds its conversation', () => {
    store.put({ ...thread, last: { title: 'Terminal', at: 10 } })
    changes.dropAdoptedTerminals(() => false)
    expect(choice()).toBeUndefined()
    expect(Object.values(store.records())[0]?.last).toMatchObject({ title: 'Terminal' })
  })

  it('drops a look a newer desktop report put back on an adopted terminal tombstone', () => {
    store.put({ ...thread, last: { title: 'Terminal', at: 10 } })
    changes.dropAdoptedTerminals((record) => record.provider === thread.provider)
    const deletedAt = Object.values(store.records())[0]?.choice
    // A desktop that missed the delete reports a newer turn, which restores the look.
    store.put({
      ...thread,
      choice: deletedAt,
      last: { title: 'Terminal', at: NOW + 500, turn: NOW + 400 }
    })
    changes.dropAdoptedTerminals((record) => record.provider === thread.provider)

    const terminal = Object.values(store.records())[0]
    expect(terminal?.choice).toEqual(deletedAt)
    expect(terminal?.last).toBeUndefined()
  })
})
