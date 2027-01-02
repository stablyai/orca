import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { closedThread } from './closed-thread'
import { projectOpenThreads } from './open-thread-records'
import { noClosedChoices } from './snooze/closed-choices'
import { movedRecordLookup, sentRecords } from './thread-keys'
import { restoreCompletion, rollbackReplacement, sameChoice } from './thread-history-writer'
import { providerForSameTurn } from './thread-provider'
import { expect, it } from 'vitest'
import {
  matchesDoneChoice,
  launchForPane,
  mergeThread,
  migrateThreadKeys,
  tabRecord,
  transferTabChoice,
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

it('rolls back a failed snooze across background work without undoing a newer message', () => {
  const before = { ...session, sentAt: 90 }
  const choice = { ...before, snoozedUntil: 900, snoozeChangedAt: 220, completionAt: 220 }
  const working = { ...session, turn: 300, at: 300 }
  const latest = mergeThread(working, choice, undefined, 310, false)
  expect(latest).toMatchObject({ snoozedUntil: 900, sentAt: 90 })
  expect(sameChoice(latest, choice, before)).toBe(true)
  expect(restoreCompletion(latest, before)).toMatchObject({
    turn: 300,
    reopenedAt: 310,
    snoozedUntil: undefined
  })
  const messaged = mergeThread({ ...working, sentAt: 320 }, latest, undefined, 330, false)
  expect(messaged.snoozedUntil).toBeUndefined()
  expect(sameChoice(messaged, choice, before)).toBe(false)
  const pending = { ...choice, key: 'provisional' }
  expect(mergeThread(working, working, pending, 340, false).snoozedUntil).toBe(900)
  expect(mergeThread(working, messaged, pending, 340, false).snoozedUntil).toBeUndefined()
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
  const snoozed = { ...session, completionAt: 220, snoozeChangedAt: 220, snoozedUntil: 900 }
  const earlierDone = { ...pending, completionAt: 210 }
  expect(mergeThread(session, snoozed, earlierDone, 400, false).snoozedUntil).toBe(900)
  const merged = mergeThread(session, snoozed, pending, 400, false)
  expect(merged.done).toBe(true)
  expect(merged.snoozedUntil).toBeUndefined()
  const restored = { ...pending, done: false, reopenedAt: 400, completionAt: 400 }
  expect(mergeThread(session, snoozed, restored, 450, false).snoozedUntil).toBeUndefined()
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

it('keeps Done and Undo when a bound launch reports an existing session mid-write', () => {
  const launch: SavedThread = {
    ...session,
    key: '["local","w","terminal","codex","launch-tab"]',
    pane: 'launch-tab',
    tabOnly: true,
    boundPane: 'pane',
    provider: null,
    turn: undefined,
    at: 50,
    done: true,
    completionAt: 150
  }
  const rows = new Map([
    [launch.key, launch],
    [session.key, session]
  ])
  const saving = new Set([launch.key])
  const candidates = migrateThreadKeys(rows, saving).tabChoices.get('pane')
  const tab = { id: 'tab', createdAt: 50 }
  const choice = launchForPane(session, tab, candidates)
  if (!choice) {
    throw new Error('The session lost its launch choice')
  }
  expect(launchForPane({ ...session, pane: 'split' }, tab, candidates)).toBeUndefined()
  expect(launchForPane({ ...session, agent: 'claude' }, tab, candidates)).toBeUndefined()
  expect(launchForPane(session, { ...tab, createdAt: 250 }, candidates)).toBeUndefined()
  expect(transferTabChoice({ ...session, turn: 160 }, choice, false).done).toBe(false)
  const first = transferTabChoice(
    { ...session, key: '["local","w","terminal","codex","pane"]', provider: null, at: 75, turn: 0 },
    choice,
    false
  )
  expect(mergeThread(session, session, first, 250, false).done).toBe(true)
  expect(mergeThread({ ...session, turn: 160 }, undefined, first, 250, false).done).toBe(false)
  const held = transferTabChoice(session, choice, true)
  expect(held.key).toBe(launch.key)
  rows.set(held.key, held)
  const pending = migrateThreadKeys(rows, saving)
  expect(pending.removed).toEqual([])
  expect(pending.heldKeys).toEqual([session.key])
  const committed = migrateThreadKeys(rows, new Set())
  expect(committed.removed).toEqual([launch.key])
  const reported = committed.rows.get(session.key)
  expect(reported).toMatchObject({ done: true, completionAt: 150, turn: 100, at: 200 })
  expect(reported && matchesDoneChoice(reported, launch)).toBe(true)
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
  const candidates = migrateThreadKeys(new Map([[launch.key, launch]]), new Set()).tabChoices.get(
    'pane'
  )
  const tab = { id: 'tab', createdAt: 200 }
  const placeholder = { ...launch, pendingClose: undefined, tabOnly: true as const }
  expect(tabRecord({ ...placeholder, boundPane: 'split' }, launch)).toBeNull()
  expect(tabRecord({ ...placeholder, boundPane: 'pane' }, launch)?.pendingClose?.kind).toBe(
    'terminal'
  )
  expect(launchForPane(session, tab, candidates)?.pendingClose).toBe(launch.pendingClose)
  expect(launchForPane({ ...session, pane: 'split' }, tab, candidates)).toBeUndefined()
  expect(launchForPane(session, { ...tab, createdAt: 300 }, candidates)).toBeUndefined()
  const before = { ...placeholder, boundPane: 'pane', done: true, completionAt: 250 }
  const marker = { ...before, pendingClose: launch.pendingClose }
  const reported = transferTabChoice(session, marker, false)
  expect(rollbackReplacement(new Map([[session.key, reported]]), before, marker)).toMatchObject({
    done: true,
    completionAt: 250,
    pendingClose: undefined
  })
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

it('moves the record of a tab dragged to another workspace, so none is left to resume twice', () => {
  const saved = { ...session, pane: 'tab:leaf', done: true, title: 'Named' }
  const live = { ...saved, workspace: 'b', key: '["local","b","terminal","codex","session"]' }
  const rows = new Map([[saved.key, saved]])
  const movedRecord = movedRecordLookup(rows, new Map())
  expect(movedRecord(live)).toBe(saved)
  expect(movedRecord({ ...live, pane: 'resumed:leaf' })).toBeUndefined()
  expect(movedRecord({ ...saved, provider: 'next', key: 'next' })).toBeUndefined()
  // Another window shows workspace b, so this one never sees the tab arrive.
  expect([...sentRecords(rows, new Map(), new Map([['tab', 'b']]))]).toEqual([[saved.key, live]])
  expect(sentRecords(rows, new Map(), new Map([['other', 'b']])).size).toBe(0)
})

it('settles a deleted chat when its last activity follows it to another workspace', () => {
  const chat = { ...session, chat: 'c', pane: 'chat:c', provider: null }
  const deleted = { ...chat, key: '["local","w","chat","c"]', deleted: true, title: '' }
  const row = { ...chat, key: '["local","b","chat","c"]', workspace: 'b' }
  const worktree = makeWorktree({ id: row.workspace, repoId: 'repo' })
  const thread = {
    ...closedThread(row, worktree, { repos: [] }),
    paneKey: row.pane,
    saved: undefined
  }
  const project = (migrated: ReturnType<typeof migrateThreadKeys>) =>
    projectOpenThreads(
      {
        migrated,
        snapshots: [{ thread, row }],
        recent: new Map(),
        structuredTabs: [],
        settledStops: [],
        sentTabs: new Map(),
        expiryTick: null,
        doneAfterMs: Infinity,
        stableRows: new WeakMap(),
        keepOpenThreads: true
      },
      noClosedChoices,
      new Set()
    )

  const rows = new Map([[deleted.key, deleted]])
  const first = project(migrateThreadKeys(rows, new Set()))
  expect(first.threads).toEqual([])
  expect(first.removed).toEqual([deleted.key])
  expect(first.updates.get(row.key)).toMatchObject({ workspace: 'b', deleted: true })

  const migrated = migrateThreadKeys(first.updates, new Set())
  expect(migrated.updates.size).toBe(0)
  expect(migrated.removed).toEqual([])
  const second = project(migrated)
  expect(second.threads).toEqual([])
  expect(second.updates.size).toBe(0)
  expect(second.removed).toEqual([])
})
