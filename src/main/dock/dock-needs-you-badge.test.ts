import { afterEach, expect, it } from 'vitest'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { BotItemBotActor, BotItemOwnerActor } from '../bots/items/bot-items-input'
import { BotItemsStore } from '../bots/items/bot-items-store'
import { DockNeedsYouBadge, type DockNeedsYouChange } from './dock-needs-you-badge'
import {
  UnreadDockBadgeCoordinator,
  type UnreadDockBadgeWindowRef
} from './unread-dock-badge-coordinator'
import { formatUnreadDockBadgeLabel } from './unread-badge'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const DAY_MS = 86_400_000

const stores: BotItemsStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.dispose()
  }
})

function ask(
  store: BotItemsStore,
  title: string,
  at: number
): { uid: string; othersLastEventId: number } {
  const { uid } = store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: null },
      title,
      status: 'working',
      links: []
    },
    BOT,
    at
  )
  const eventId = store.set(
    uid,
    { status: 'needs_you', ask: { questions: [{ prompt: title, options: [] }] } },
    BOT,
    at
  ).eventId
  if (typeof eventId !== 'number') {
    throw new Error('needs_you did not record an event')
  }
  return { uid, othersLastEventId: eventId }
}

function badgeRig(options?: { enabled?: boolean }) {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  let now = 20 * DAY_MS
  let enabled = options?.enabled ?? true
  const applied: number[] = []
  let live: UnreadDockBadgeWindowRef[] = [{ windowKey: MAIN_WINDOW_KEY, webContentsId: 1 }]
  const coordinator = new UnreadDockBadgeCoordinator({
    getLiveFullWindows: () => live,
    applyCount: (count) => {
      applied.push(count)
    }
  })
  const settingsListeners = new Set<(updates: { notifications?: unknown }) => void>()
  const changeListeners = new Set<(event: DockNeedsYouChange) => void>()
  const catalogListeners = new Set<() => void>()
  let failReads = 0
  let catalogEmpty = false
  let holdRead = false
  let releaseRead: (() => void) | null = null
  let scheduled: { run: () => void; delayMs: number } | null = null
  const badge = new DockNeedsYouBadge({
    isEnabled: () => enabled,
    onSettingsChanged: (listener) => {
      settingsListeners.add(listener)
      return () => settingsListeners.delete(listener)
    },
    needsYouCounts: (at) => {
      if (failReads > 0) {
        failReads -= 1
        return Promise.resolve(null)
      }
      const read = () =>
        catalogEmpty ? { counts: {}, othersLast: {}, at } : store.needsYou([BOT.botId], at)
      if (holdRead) {
        holdRead = false
        return new Promise((resolve) => {
          releaseRead = () => resolve(read())
        })
      }
      return Promise.resolve(read())
    },
    onBotsChanged: (listener) => {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    onBotsWritten: (listener) => {
      catalogListeners.add(listener)
      return () => catalogListeners.delete(listener)
    },
    setNeedsYouCount: (count) => coordinator.setNeedsYouCount(count),
    setBadgeEnabled: (next) => coordinator.setBadgeEnabled(next),
    now: () => now,
    schedule: (run, delayMs) => {
      scheduled = { run, delayMs }
      return {
        cancel: () => {
          if (scheduled?.run === run) {
            scheduled = null
          }
        }
      }
    }
  })
  coordinator.reportCount(1, 0)

  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve()
    }
  }

  function emit(change: DockNeedsYouChange): void {
    for (const listener of changeListeners) {
      listener(change)
    }
  }

  function emitNeedsYou(): void {
    emit({ kinds: ['items'], needsYou: store.needsYou([BOT.botId], now) })
  }

  return {
    store,
    coordinator,
    badge,
    applied,
    flush,
    emit,
    emitNeedsYou,
    at: () => now,
    snoozeUntil: (from = now) => from + DAY_MS,
    scheduledDelay: () => scheduled?.delayMs ?? null,
    failNextReads(count: number) {
      failReads = count
    },
    holdNextRead() {
      holdRead = true
    },
    releaseHeldRead() {
      const release = releaseRead
      releaseRead = null
      if (!release) {
        throw new Error('no read is held')
      }
      release()
    },
    setNow(next: number) {
      now = next
    },
    touchCatalog() {
      for (const listener of catalogListeners) {
        listener()
      }
    },
    dropCatalog() {
      catalogEmpty = true
      for (const listener of catalogListeners) {
        listener()
      }
    },
    setEnabled(next: boolean) {
      enabled = next
      for (const listener of settingsListeners) {
        listener({ notifications: { dockUnreadBadge: next } })
      }
    },
    setFloor(count: number) {
      coordinator.reportCount(1, count)
    },
    addSecondary(count: number) {
      live = [
        { windowKey: MAIN_WINDOW_KEY, webContentsId: 1 },
        { windowKey: 'win-2', webContentsId: 2 }
      ]
      coordinator.reportCount(2, count)
    },
    closeAllWindows() {
      const previous = live
      live = []
      for (const entry of previous) {
        coordinator.dropWindow(entry.webContentsId)
      }
      coordinator.refresh()
    },
    reopenMain(count: number) {
      live = [{ windowKey: MAIN_WINDOW_KEY, webContentsId: 1 }]
      coordinator.reportCount(1, count)
    },
    async fireSnooze(): Promise<void> {
      if (!scheduled) {
        throw new Error('no snooze wake was scheduled')
      }
      now += scheduled.delayMs
      const run = scheduled.run
      scheduled = null
      run()
      await flush()
    },
    stop: () => badge.stop(),
    label: () => formatUnreadDockBadgeLabel(applied.at(-1) ?? 0)
  }
}

it('counts a Needs you item, ignores snoozed items, and clears when it is answered, done, or cancelled', async () => {
  const rig = badgeRig()
  const asked = ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')

  const snoozed = ask(rig.store, 'Which headline?', rig.at())
  rig.store.ownerSnooze({ items: [snoozed], until: rig.snoozeUntil() }, OWNER, rig.at())
  rig.emitNeedsYou()
  expect(rig.applied).toEqual([1])

  rig.store.ownerComment(asked.uid, 'Ship the first one.', OWNER, [], rig.at())
  rig.emitNeedsYou()
  expect(rig.applied).toEqual([1, 0])
  expect(rig.label()).toBe('')

  const done = ask(rig.store, 'Write the note', rig.at())
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(1)
  rig.store.ownerStatus({ uids: [done.uid], to: 'done' }, OWNER, rig.at())
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(0)

  const cancelled = ask(rig.store, 'Skip the extra', rig.at())
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(1)
  rig.store.ownerStatus({ uids: [cancelled.uid], to: 'canceled' }, OWNER, rig.at())
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(0)
  expect(rig.label()).toBe('')
  rig.stop()
})

it('adds the unread floor once, keeps Needs you after closing all windows, caps at 100 (99+), and clears when disabled', async () => {
  const rig = badgeRig()
  ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])

  rig.setFloor(2)
  expect(rig.applied).toEqual([1, 3])
  rig.setFloor(2)
  rig.addSecondary(9)
  rig.emitNeedsYou()
  expect(rig.applied).toEqual([1, 3])

  rig.closeAllWindows()
  expect(rig.applied.at(-1)).toBe(1)

  rig.reopenMain(2)
  expect(rig.applied.at(-1)).toBe(3)

  for (let i = 0; i < 99; i += 1) {
    ask(rig.store, `Question ${i}`, rig.at())
  }
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(100)
  expect(formatUnreadDockBadgeLabel(0)).toBe('')
  expect(formatUnreadDockBadgeLabel(99)).toBe('99')
  expect(formatUnreadDockBadgeLabel(100)).toBe('99+')
  expect(rig.label()).toBe('99+')

  const beforeFloorBump = rig.applied.length
  rig.setFloor(8)
  expect(rig.applied).toHaveLength(beforeFloorBump)
  expect(rig.applied.at(-1)).toBe(100)

  rig.setEnabled(false)
  expect(rig.applied.at(-1)).toBe(0)
  expect(rig.label()).toBe('')
  rig.stop()
})

it('reloads snoozed items when enabled or when a multi-turn snooze expires', async () => {
  const disabledRig = badgeRig({ enabled: false })
  const snoozed = ask(disabledRig.store, 'Which release?', disabledRig.at())
  disabledRig.store.ownerSnooze(
    { items: [snoozed], until: disabledRig.snoozeUntil() },
    OWNER,
    disabledRig.at()
  )
  disabledRig.badge.start()
  await disabledRig.flush()
  disabledRig.emitNeedsYou()
  expect(disabledRig.applied).toEqual([])

  disabledRig.setEnabled(true)
  await disabledRig.flush()
  expect(disabledRig.applied).toEqual([])

  await disabledRig.fireSnooze()
  expect(disabledRig.applied).toEqual([1])
  expect(disabledRig.label()).toBe('1')
  disabledRig.stop()

  const longRig = badgeRig()
  const longSnoozed = ask(longRig.store, 'Which release?', longRig.at())
  longRig.store.ownerSnooze(
    { items: [longSnoozed], until: longRig.at() + 40 * DAY_MS },
    OWNER,
    longRig.at()
  )
  longRig.badge.start()
  await longRig.flush()
  expect(longRig.applied).toEqual([])
  expect(longRig.scheduledDelay()).toBe(2 ** 31 - 1)

  await longRig.fireSnooze()
  expect(longRig.applied).toEqual([])
  const remaining = longRig.scheduledDelay()
  expect(remaining).toBeTypeOf('number')
  expect(remaining ?? 0).toBeGreaterThan(0)
  expect(remaining ?? 0).toBeLessThan(2 ** 31 - 1)

  await longRig.fireSnooze()
  expect(longRig.applied).toEqual([1])
  expect(longRig.label()).toBe('1')
  longRig.stop()
})

it('ignores a stale Needs you notice without cancelling an in-flight snooze reload', async () => {
  const rig = badgeRig()
  const snoozed = ask(rig.store, 'Which release?', rig.at())
  rig.store.ownerSnooze({ items: [snoozed], until: rig.snoozeUntil() }, OWNER, rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([])
  const publishedAt = rig.at()

  rig.holdNextRead()
  await rig.fireSnooze()
  const current = rig.store.needsYou([BOT.botId], rig.at())
  rig.emit({
    kinds: ['items'],
    needsYou: { ...current, at: rig.at() + 60_000, counts: {} }
  })
  rig.releaseHeldRead()
  await rig.flush()
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')

  rig.emit({
    kinds: ['items'],
    needsYou: { ...rig.store.needsYou([BOT.botId], rig.at()), at: publishedAt - 1, counts: {} }
  })
  await rig.flush()
  expect(rig.applied).toEqual([1])
  rig.stop()
})

it('counts a read after the clock steps backward and ignores a notice from the old clock', async () => {
  const rig = badgeRig()
  ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])
  const oldAt = rig.at()

  rig.setNow(oldAt - 60 * 60 * 1000)
  ask(rig.store, 'Which headline?', rig.at())
  rig.touchCatalog()
  await rig.flush()
  expect(rig.applied).toEqual([1, 2])

  const current = rig.store.needsYou([BOT.botId], rig.at())
  rig.emit({
    kinds: ['items'],
    needsYou: { ...current, at: oldAt, counts: {} }
  })
  expect(rig.applied).toEqual([1, 2])
  expect(rig.label()).toBe('2')
  rig.stop()
})

it('rereads a delayed notice after a backward clock step and recovers after a notice lands during a read', async () => {
  const rig = badgeRig()
  const open = ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])
  const oldAt = rig.at()

  rig.store.ownerStatus({ uids: [open.uid], to: 'done' }, OWNER, rig.at())
  rig.setNow(oldAt - 60 * 60 * 1000)
  const done = rig.store.needsYou([BOT.botId], rig.at())
  rig.emit({
    kinds: ['items'],
    needsYou: { ...done, at: rig.at() - 5_000, counts: { bot: 9 } }
  })
  await rig.flush()
  expect(rig.applied).toEqual([1, 0])

  const again = ask(rig.store, 'Which headline?', rig.at())
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(1)

  rig.holdNextRead()
  rig.touchCatalog()
  rig.emit({
    kinds: ['items'],
    needsYou: { ...rig.store.needsYou([BOT.botId], rig.at()), counts: { bot: 4 } }
  })
  expect(rig.applied.at(-1)).toBe(4)
  rig.releaseHeldRead()
  await rig.flush()

  rig.store.ownerStatus({ uids: [again.uid], to: 'done' }, OWNER, rig.at())
  rig.setNow(rig.at() - 60 * 60 * 1000)
  const cleared = rig.store.needsYou([BOT.botId], rig.at())
  rig.emit({
    kinds: ['items'],
    needsYou: { ...cleared, at: rig.at() - 5_000, counts: { bot: 9 } }
  })
  await rig.flush()
  expect(rig.applied.at(-1)).toBe(0)
  expect(rig.label()).toBe('')
  rig.stop()
})

it('recovers from failed reads, accepts a notice after retries exhaust, and clears when the last bot is deleted', async () => {
  const retryRig = badgeRig()
  ask(retryRig.store, 'Which release?', retryRig.at())
  retryRig.failNextReads(1)
  retryRig.badge.start()
  await retryRig.flush()
  expect(retryRig.applied).toEqual([])
  expect(retryRig.scheduledDelay()).toBe(2_000)

  await retryRig.fireSnooze()
  expect(retryRig.applied).toEqual([1])

  retryRig.dropCatalog()
  await retryRig.flush()
  expect(retryRig.applied).toEqual([1, 0])
  expect(retryRig.label()).toBe('')
  retryRig.stop()

  const exhaustedRig = badgeRig()
  ask(exhaustedRig.store, 'Which release?', exhaustedRig.at())
  exhaustedRig.failNextReads(4)
  exhaustedRig.badge.start()
  await exhaustedRig.flush()
  expect(exhaustedRig.applied).toEqual([])

  await exhaustedRig.fireSnooze()
  await exhaustedRig.fireSnooze()
  await exhaustedRig.fireSnooze()
  expect(exhaustedRig.scheduledDelay()).toBeNull()

  exhaustedRig.emitNeedsYou()
  expect(exhaustedRig.applied).toEqual([1])
  expect(exhaustedRig.label()).toBe('1')
  exhaustedRig.stop()
})
