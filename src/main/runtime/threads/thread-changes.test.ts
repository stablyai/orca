import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { closeThreadPane, type ThreadClose } from './close-thread-pane'
import { ThreadChanges, type LocatedThread } from './thread-changes'
import { ThreadRecordStore } from './thread-record-store'

const thread = {
  workspace: 'repo::/work/a',
  agent: 'claude',
  provider: 'session-1',
  pane: 'tab-1:leaf-1'
}
const id = 'thread'

let ui: Partial<PersistedUIState>
let store: ThreadRecordStore
let row: AgentStatusIpcPayload
let running: boolean
let close: () => Promise<ThreadClose>
let changes: ThreadChanges

beforeEach(() => {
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
  close = async () => 'skipped'
  changes = new ThreadChanges({
    store,
    locate: (): LocatedThread => ({ thread, row, running }),
    close: () => close(),
    markRead: () => {},
    workerQuestions: () => []
  })
})

const choice = () => Object.values(store.records())[0]?.choice?.state

describe('thread changes', () => {
  it('undoes Done with the snooze it ended', async () => {
    await changes.change({ id, action: 'snooze', forMs: 60_000 })
    const snoozed = store.snooze(thread.pane)
    const { change } = await changes.change({ id, action: 'done' })
    expect(choice()).toBe('done')
    expect(store.snooze(thread.pane)).toMatchObject({ cleared: true })

    await changes.change({ id, action: 'undo', expect: change })
    expect(choice()).toBe('open')
    expect(store.snooze(thread.pane)).toMatchObject({
      agent: 'claude',
      until: typeof snoozed === 'object' ? snoozed.until : 0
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
})

describe('closing a done thread', () => {
  const stopped = { handle: 'term', tabId: 'tab-1', ptyKilled: true }
  const closing = (
    inspection: Awaited<
      ReturnType<Parameters<typeof closeThreadPane>[0]['queries']['inspectTerminalProcess']>
    >,
    current: () => boolean = () => true
  ) => {
    const closeTerminal = vi.fn(async () => stopped)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closing a terminal pane uses only these members.
    const deps = {
      records: { getTerminalHandleForPaneKey: () => 'term' },
      queries: { inspectTerminalProcess: async () => inspection },
      tabClose: { closeTerminal }
    } as unknown as Parameters<typeof closeThreadPane>[0]
    return closeThreadPane(deps, thread, { current, onlyIfIdle: true }).then((result) => [
      result,
      closeTerminal.mock.calls.length
    ])
  }

  it('never ends other work, or a pane it cannot read', async () => {
    const agent = { foregroundProcess: 'claude', hasChildProcesses: true }
    await expect(closing(agent)).resolves.toEqual(['closed', 1])
    await expect(closing({ ...agent, foregroundProcess: 'vim' })).resolves.toEqual(['skipped', 0])
    await expect(closing({ ...agent, foregroundProcess: null })).resolves.toEqual(['skipped', 0])
    await expect(closing({ ...agent, childProcessEvidence: 'unverifiable' })).resolves.toEqual([
      'skipped',
      0
    ])
  })

  it('stops when the thread moved on while it looked', async () => {
    const agent = { foregroundProcess: 'claude', hasChildProcesses: true }
    await expect(closing(agent, () => false)).resolves.toEqual(['skipped', 0])
  })
})
