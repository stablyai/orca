import { describe, expect, it } from 'vitest'
import type { SyncedThread } from '#shared/threads/thread-sync-wire'
import type { SavedThread } from '../thread-record'
import { hostIdentity, reportToHost, takeHostThread } from './reconcile-host-thread'

const NOW = 1_800_000_000_000
const MINUTE = 60_000
/** This computer's clock is an hour ahead of the host's. */
const BEHIND = 60 * MINUTE
const TURN = NOW - BEHIND - 10 * MINUTE
const row: SavedThread = {
  key: 'thread-1',
  host: 'local',
  workspace: 'repo::/work/a',
  agent: 'claude',
  chat: null,
  provider: 'session-1',
  pane: 'tab-1:11111111-1111-4111-8111-111111111111',
  title: 'Fix it',
  at: TURN,
  turn: TURN
}
const context = { isOpen: false, now: NOW }

function hostThread(fields: Partial<SyncedThread>): SyncedThread {
  const thread = hostIdentity(row)?.thread
  if (!thread) {
    throw new Error('The row names no thread')
  }
  return { ...thread, last: { title: 'Fix it', at: TURN, turn: TURN }, ...fields }
}
const take = (saved: SavedThread, fields: Partial<SyncedThread>) =>
  takeHostThread(saved, hostThread(fields), BEHIND, context)

// Each of these loses a person's thread, or brings back one they deleted, on every computer they use.
describe('a saved thread and its host', () => {
  it('keeps an Undo made before the host answered the Done', () => {
    const done = { ...row, done: true, completionAt: NOW - 1000 }
    const sent = reportToHost(done, undefined, { behind: BEHIND, floor: 0 }, context)
    const choice = sent?.choice
    expect(choice).toEqual({ state: 'done', at: NOW - 1000 - BEHIND, turn: TURN })
    const undone = { ...row, done: false, completionAt: NOW - 500 }
    expect(take(undone, { choice })).toBeUndefined()
    expect(
      reportToHost(undone, hostThread({ choice }), { behind: BEHIND, floor: 0 }, context)?.choice
    ).toEqual({ state: 'open', at: NOW - 500 - BEHIND, turn: TURN })
  })

  it('dates a delete by when it was made, also where the clock of the host is ahead', () => {
    const at = NOW + BEHIND - 2 * MINUTE
    const deleted = { ...row, at, turn: at, deleted: true, completionAt: NOW - MINUTE }
    const sent = reportToHost(deleted, undefined, { behind: -BEHIND, floor: 0 }, context)
    expect(sent?.choice?.at).toBe(NOW - MINUTE + BEHIND)
  })

  it('lifts a delete only when the thread was used or reopened after it', () => {
    // Saved by a version that kept no time of a delete.
    const deleted = { ...row, title: '', deleted: true }
    expect(take(deleted, { choice: { state: 'open', at: TURN + MINUTE } })).toBeUndefined()
    const last = { title: 'More', at: TURN + MINUTE, turn: TURN + MINUTE }
    expect(take(deleted, { last })).toMatchObject({ title: 'More', deleted: undefined })
    const later = { ...deleted, completionAt: TURN + BEHIND + 2 * MINUTE }
    expect(take(later, { last })).toBeUndefined()
    expect(take(later, { last, reopenedAt: TURN + 3 * MINUTE })).toMatchObject({ title: 'More' })
  })

  it('keeps a Done from before the snooze ran out, not from before the person woke it', () => {
    const done = { ...row, done: true, completionAt: NOW - 5 * MINUTE }
    const returnedAt = NOW - MINUTE - BEHIND
    expect(take(done, { snooze: { endedAt: returnedAt, returnedAt } })).toBeUndefined()
    const woken = { endedAt: returnedAt, returnedAt, early: true as const }
    expect(take(done, { snooze: woken })).toMatchObject({ done: false, completionAt: NOW - MINUTE })
  })

  it('keeps a longer snooze that the host did not hear of', () => {
    const returnedAt = NOW - MINUTE - BEHIND
    const ranOut = { endedAt: returnedAt, returnedAt }
    const snoozed = { ...row, snoozeChangedAt: NOW - 5 * MINUTE, completionAt: NOW - 5 * MINUTE }
    expect(take({ ...snoozed, snoozedUntil: NOW + MINUTE }, { snooze: ranOut })).toBeUndefined()
    const same = take({ ...snoozed, snoozedUntil: NOW - MINUTE }, { snooze: ranOut })
    expect(same).toMatchObject({ snoozedUntil: undefined, wokeAt: NOW - MINUTE })
  })

  it('takes back a Done that only a week of rest made, once', () => {
    const week = 7 * 24 * 60 * MINUTE
    const at = NOW - 8 * 24 * 60 * MINUTE
    const rested = { ...row, at, turn: at, done: true, completionAt: at + week }
    const last = { title: 'Fix it', at, turn: at }
    const undone = { last, choice: { state: 'open' as const, at: NOW - 2 * week, turn: at } }
    expect(take(rested, undone)).toBeUndefined()
    undone.choice.at = NOW - MINUTE - BEHIND
    const open = take(rested, undone)
    expect(open).toMatchObject({ done: false, reopenedAt: NOW - MINUTE })
    const again = { ...rested, reopenedAt: NOW - MINUTE, completionAt: NOW - MINUTE + week }
    expect(take(again, undone)).toBeUndefined()
    // A shorter rest here must not date this window's last use before an older choice there.
    const day = week / 7
    const early = { ...rested, completionAt: at + day, restedAt: at + day, restedFrom: at }
    expect(take(early, { last, choice: { ...undone.choice, at: at - 2 * day } })).toBeUndefined()
    // Reopened there while a turn from before this rest still ran: its later end must not outdate that.
    const from = at + day
    const resting = {
      ...rested,
      reopenedAt: from,
      completionAt: from + week,
      restedAt: from + week,
      restedFrom: from
    }
    const ended = { title: 'More', at: at + 2 * day, turn: at + day / 2 }
    const reopened = { state: 'open' as const, at: at + 1.5 * day, turn: ended.turn }
    expect(take(resting, { last: ended, choice: reopened })).toMatchObject({ done: false })
    const heard = take(resting, { last: ended })
    expect(heard).toMatchObject({ done: true, at: ended.at })
    expect(take(heard ?? resting, { last: ended, choice: reopened })).toMatchObject({ done: false })
    // Snoozed elsewhere: this window has no choice of its own to date by the week's end.
    const snooze = { until: NOW + MINUTE - BEHIND, setAt: at + MINUTE }
    const asleep = take(rested, { last, snooze })
    expect(asleep).toMatchObject({ done: false, completionAt: undefined })
    expect(asleep?.snoozedUntil).toBe(NOW + MINUTE)
    // Used elsewhere since: the old copy's rest must not make it done for everyone.
    const used = { title: 'More', at: NOW - 24 * 60 * MINUTE, turn: NOW - 24 * 60 * MINUTE }
    expect(take(rested, { last: used })).toMatchObject({ title: 'More', done: false })
    // Taken back here: its host still counts the week from an older choice.
    const mine = { ...rested, done: false, completionAt: NOW, reopenedAt: NOW }
    const old = hostThread({ last, choice: { state: 'open', at, turn: at } })
    const sent = reportToHost(mine, old, { behind: 0, floor: 0 }, context)
    expect(sent?.choice).toMatchObject({ state: 'open', at: NOW })
  })

  it('takes a delete for a closed thread, and leaves an open one to its host', () => {
    const choice = { state: 'deleted' as const, at: TURN + MINUTE, turn: TURN }
    expect(take(row, { choice })).toMatchObject({ deleted: true, title: '' })
    // Its window dated the turn itself, a little later than the host.
    expect(take({ ...row, turn: TURN + 500 }, { choice })).toMatchObject({ deleted: true })
    const open = { ...context, isOpen: true }
    expect(takeHostThread(row, hostThread({ choice }), BEHIND, open)).toBeUndefined()
  })
})
