import { rollbackReplacement } from './thread-history-writer'
import { providerForSameTurn } from './thread-provider'
import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  closedThread,
  describe as describeThread,
  pendingLaunchForPane,
  mergeThread,
  migrateThreadKeys,
  type SavedThread
} from './thread-record'

const session: SavedThread = {
  key: '["local","w","terminal","codex","session"]',
  host: 'local',
  workspace: 'w',
  agent: 'codex',
  provider: 'session',
  pane: 'pane',
  chat: null,
  title: 'Question',
  at: 200,
  turn: 100,
  done: false
}

it('keeps an explicit title that matches the untitled placeholder', () => {
  const worktree = makeWorktree({ id: 'w', repoId: 'r', path: '/w' })
  const pane = chatPaneKey('chat')
  const row = { ...session, chat: 'chat', pane }
  const base = {
    ...closedThread(row, worktree, { repos: [] }),
    paneKey: pane,
    paneTitle: 'NEW THREAD',
    untitledChat: false
  }
  const saved = describeThread(base, undefined)
  expect(saved).toMatchObject({ title: 'NEW THREAD', untitled: false })
  expect(closedThread(saved!, worktree, { repos: [] })).toMatchObject({
    paneTitle: 'NEW THREAD',
    untitledChat: false
  })
})

it('replaces a saved placeholder title with a real one and keeps a real title over a placeholder', () => {
  const placeholder = { ...session, title: 'New thread', untitled: true }
  const renamed = { ...session, title: 'Question', untitled: false, at: 300 }
  const merged = mergeThread(renamed, placeholder, undefined, 350, false)
  expect(merged).toMatchObject({ title: 'Question', untitled: false })
  const nextPlaceholder = { ...session, title: 'New thread', untitled: true, at: 400 }
  expect(mergeThread(nextPlaceholder, renamed, undefined, 450, false)).toMatchObject({
    title: 'Question',
    untitled: false
  })
})

it('keeps a named prior title together with its non-placeholder flag', () => {
  const named = { ...session, title: 'Question', untitled: false, at: 200 }
  const placeholder = { ...session, title: 'New thread', untitled: true, at: 300 }
  expect(mergeThread(placeholder, named, undefined, 400, false)).toMatchObject({
    title: 'Question',
    untitled: false
  })
})

it('keeps a same-turn Done choice when the provider ID arrives before the pane closes', () => {
  const pending = {
    ...session,
    key: '["local","w","terminal","codex","pane"]',
    title: 'Updated question',
    at: 250,
    done: true,
    completionAt: 300
  }
  const transient = { ...pending, provider: null }
  expect(mergeThread(transient, pending, undefined, 400, false).provider).toBe('session')
  const original = new Map([
    [session.key, session],
    [pending.key, pending]
  ])
  expect(migrateThreadKeys(original, new Set([pending.key])).removed).toEqual([])
  const migrated = migrateThreadKeys(original, new Set())
  const recover = providerForSameTurn(migrated.rows)
  expect(recover(transient).key).toBe(session.key)
  expect(recover({ ...transient, turn: 500 }).key).toBe(pending.key)
  expect(migrated.removed).toEqual([pending.key])
  expect(migrated.updates.get(session.key)).toMatchObject({
    done: true,
    title: 'Updated question',
    at: 250
  })
  expect(mergeThread(session, session, pending, 400, false).done).toBe(true)
  expect(mergeThread({ ...session, turn: 500 }, session, pending, 500, false).done).toBe(false)
})

it('keeps deletion when a delayed provider ID joins a newer snapshot of the same turn', () => {
  const deleted = {
    ...session,
    key: '["local","w","terminal","codex","pane"]',
    title: '',
    deleted: true,
    at: 150
  }
  const rows = new Map([
    [session.key, session],
    [deleted.key, deleted]
  ])
  const migrated = migrateThreadKeys(rows, new Set())
  expect(migrated.rows.get(session.key)).toMatchObject({ deleted: true, title: '' })
  expect(migrated.rows.has(deleted.key)).toBe(false)
  rows.set(session.key, { ...session, turn: 350, at: 400 })
  expect(migrateThreadKeys(rows, new Set()).rows.get(session.key)?.deleted).toBeUndefined()
})

it('retains the exact unconfirmed process across same-turn updates and provider migration', () => {
  const pending: SavedThread = {
    ...session,
    key: '["local","w","terminal","codex","pane"]',
    pendingClose: { kind: 'terminal', pane: 'pane', handle: 'first', ptyId: 'pty1' }
  }
  const rows = new Map([
    [session.key, session],
    [pending.key, pending]
  ])
  const previous = migrateThreadKeys(rows, new Set()).rows.get(session.key)
  const refreshed = mergeThread({ ...session, at: 400 }, previous, undefined, 450, false)
  expect(refreshed.pendingClose).toEqual({
    kind: 'terminal',
    pane: 'pane',
    handle: 'first',
    ptyId: 'pty1'
  })
  expect(
    mergeThread({ ...session, turn: 500 }, refreshed, undefined, 510, false).pendingClose
  ).toBeUndefined()
})

it('recovers a completed snapshot without a turn clock only at the same pane timestamp', () => {
  const saved = { ...session, done: true, turn: undefined }
  const snapshot = { ...saved, key: 'provisional', provider: null, done: false }
  const rows = new Map([[saved.key, saved]])
  const recover = providerForSameTurn(rows)
  const recovered = recover(snapshot)
  expect(recovered.key).toBe(session.key)
  expect(mergeThread(recovered, saved, undefined, 300, false).done).toBe(true)
  expect(recover({ ...snapshot, at: 201 }).key).toBe('provisional')
  expect(recover({ ...snapshot, host: 'local', workspace: 'other' }).key).toBe('provisional')
  rows.set('other', { ...saved, key: 'other', provider: 'other' })
  expect(providerForSameTurn(rows)(snapshot).key).toBe('provisional')
})

function describeWorking(paneKey: string, status: Partial<AgentStatusEntry>) {
  const entry: AgentStatusEntry = {
    state: 'working',
    prompt: 'Question',
    updatedAt: 500,
    stateStartedAt: 500,
    paneKey,
    stateHistory: [],
    ...status
  }
  const worktree = makeWorktree({ id: 'w', repoId: 'r', path: '/w' })
  const row = describeThread(
    {
      ...closedThread(session, worktree, { repos: [] }),
      paneKey,
      latestTimestamp: entry.updatedAt,
      currentAgentEntry: entry,
      currentAgentState: 'working'
    },
    undefined
  )
  if (!row) {
    throw new Error('Expected a thread record')
  }
  return row
}

it.each([
  ['shell', { workingMode: 'monitoring', stateStartedAt: 500 }],
  // A row held by an agent child keeps the clock it had while compacting.
  ['agent', { stateStartedAt: 400 }]
] as const)(
  'keeps a Done chat done when compaction ends over a background %s, until a real turn',
  (_child, held) => {
    const pane = chatPaneKey('chat')
    const lead = (state: 'working' | 'done', stateStartedAt: number) => ({
      mainAgent: { state, stateStartedAt }
    })
    const done: SavedThread = {
      ...describeWorking(pane, { ...lead('working', 100), stateStartedAt: 100, updatedAt: 200 }),
      done: true,
      completionAt: 300
    }
    const compacting = describeWorking(pane, {
      ...lead('working', 400),
      commandOnly: true,
      stateStartedAt: 400
    })
    const compacted = mergeThread(compacting, done, undefined, 450, false)
    const childHeld = describeWorking(pane, { ...lead('done', 500), ...held })
    const kept = mergeThread(childHeld, compacted, undefined, 550, false)
    expect(kept).toMatchObject({ done: true, completionAt: 300, turn: 100 })
    expect(kept.reopenedAt).toBeUndefined()

    const turn = describeWorking(pane, {
      ...lead('working', 600),
      stateStartedAt: 600,
      updatedAt: 600
    })
    expect(mergeThread(turn, kept, undefined, 650, false)).toMatchObject({ done: false, turn: 600 })
  }
)

it('transfers an unresolved launch stop only to its original pane and tab lifetime', () => {
  const launch: SavedThread = {
    ...session,
    key: '["local","w","terminal","codex","launch-tab"]',
    pane: 'launch-tab',
    provider: null,
    turn: undefined,
    pendingClose: { kind: 'terminal', pane: 'pane', handle: 'first', ptyId: 'pty1' }
  }
  const rows = new Map([[launch.key, launch]])
  const lookup = (key: string) => rows.get(key)
  const tab = { id: 'tab', createdAt: 200 }
  expect(pendingLaunchForPane(session, tab, lookup)?.pendingClose).toBe(launch.pendingClose)
  expect(pendingLaunchForPane({ ...session, pane: 'split' }, tab, lookup)).toBeUndefined()
  expect(pendingLaunchForPane(session, { ...tab, createdAt: 300 }, lookup)).toBeUndefined()
})

it('rolls back a failed close reservation after a title and provider update', () => {
  const before = { ...session, key: 'provisional', provider: null }
  const stop = { kind: 'terminal' as const, handle: 'first', ptyId: 'pty1', pane: 'pane' }
  const marker = { ...before, pendingClose: stop }
  const latest = { ...session, title: 'New title', pendingClose: stop }
  const rows = new Map([[session.key, latest]])
  expect(rollbackReplacement(rows, before, marker)).toEqual({
    ...session,
    title: 'New title',
    pendingClose: undefined
  })
  rows.set(session.key, { ...latest, pendingClose: { ...stop } })
  expect(rollbackReplacement(rows, before, marker)).toBeUndefined()
})
