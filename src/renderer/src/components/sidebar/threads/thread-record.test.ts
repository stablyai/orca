import { rollbackReplacement } from './thread-history-writer'
import { providerForSameTurn } from './thread-provider'
import { expect, it } from 'vitest'
import {
  matchesDoneChoice,
  pendingLaunchForPane,
  mergeThread,
  migrateThreadKeys,
  tabRecord,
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

it('keeps Undo on a late provider and turn clock without undoing a newer choice', () => {
  const choice: SavedThread = {
    ...session,
    key: '["local","w","terminal","codex","pane"]',
    provider: null,
    turn: 0,
    at: 150,
    done: true,
    completionAt: 300
  }
  const reported = mergeThread(session, undefined, choice, 350, false)
  expect(matchesDoneChoice(reported, choice)).toBe(true)
  expect(matchesDoneChoice({ ...reported, completionAt: 400 }, choice)).toBe(false)
  expect(matchesDoneChoice({ ...reported, turn: 450 }, choice)).toBe(false)
  expect(matchesDoneChoice({ ...reported, pane: 'another' }, choice)).toBe(false)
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
  const placeholder = { ...launch, pendingClose: undefined, tabOnly: true as const }
  expect(tabRecord({ ...placeholder, boundPane: 'split' }, launch)).toBeNull()
  expect(tabRecord({ ...placeholder, boundPane: 'pane' }, launch)?.pendingClose?.kind).toBe(
    'terminal'
  )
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
