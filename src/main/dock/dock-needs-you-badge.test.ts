import { afterEach, expect, it } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { BotItemBotActor, BotItemOwnerActor } from '../bots/bot-items-input'
import { BotItemsStore } from '../bots/bot-items-store'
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

it('formats an empty badge as blank and caps the label at 99+', () => {
  expect(formatUnreadDockBadgeLabel(0)).toBe('')
  expect(formatUnreadDockBadgeLabel(1)).toBe('1')
  expect(formatUnreadDockBadgeLabel(99)).toBe('99')
  expect(formatUnreadDockBadgeLabel(100)).toBe('99+')
  expect(formatUnreadDockBadgeLabel(140)).toBe('99+')
})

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

it('adds the unread floor once and caps the combined total at 99+', async () => {
  const rig = badgeRig()
  ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])

  rig.setFloor(2)
  expect(rig.applied).toEqual([1, 3])
  rig.setFloor(2)
  expect(rig.applied).toEqual([1, 3])
  rig.addSecondary(9)
  expect(rig.applied).toEqual([1, 3])
  rig.emitNeedsYou()
  expect(rig.applied).toEqual([1, 3])

  for (let i = 0; i < 99; i += 1) {
    ask(rig.store, `Question ${i}`, rig.at())
  }
  rig.emitNeedsYou()
  expect(rig.applied.at(-1)).toBe(100)
  expect(rig.label()).toBe('99+')
  rig.setFloor(8)
  expect(rig.applied.at(-1)).toBe(100)
  rig.stop()
})

it('stays clear while the Dock badge setting is off and counts an item when its snooze ends', async () => {
  const rig = badgeRig({ enabled: false })
  const snoozed = ask(rig.store, 'Which release?', rig.at())
  rig.store.ownerSnooze({ items: [snoozed], until: rig.snoozeUntil() }, OWNER, rig.at())
  rig.badge.start()
  await rig.flush()
  rig.emitNeedsYou()
  expect(rig.applied).toEqual([])

  rig.setEnabled(true)
  await rig.flush()
  expect(rig.applied).toEqual([])

  await rig.fireSnooze()
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')
  rig.stop()
})

it('waits out a snooze longer than one timer, then counts the item when it ends', async () => {
  const rig = badgeRig()
  const snoozed = ask(rig.store, 'Which release?', rig.at())
  rig.store.ownerSnooze({ items: [snoozed], until: rig.at() + 40 * DAY_MS }, OWNER, rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([])
  expect(rig.scheduledDelay()).toBe(2 ** 31 - 1)

  await rig.fireSnooze()
  expect(rig.applied).toEqual([])
  const remaining = rig.scheduledDelay()
  expect(remaining).toBeTypeOf('number')
  expect(remaining ?? 0).toBeGreaterThan(0)
  expect(remaining ?? 0).toBeLessThan(2 ** 31 - 1)

  await rig.fireSnooze()
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')
  rig.stop()
})

it('ignores a Needs you snapshot older than the count already applied', async () => {
  const rig = badgeRig()
  ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])

  const current = rig.store.needsYou([BOT.botId], rig.at())
  rig.emit({
    kinds: ['items'],
    needsYou: { ...current, at: rig.at() - DAY_MS, counts: {} }
  })
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')

  rig.emitNeedsYou()
  expect(rig.applied).toEqual([1])
  rig.stop()
})

it('keeps a snooze reload when an older notice arrives while it is reading', async () => {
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
    needsYou: { ...current, at: publishedAt - 1, counts: {} }
  })
  rig.releaseHeldRead()
  await rig.flush()
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')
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

it('rereads when a fresh notice follows a backward clock step', async () => {
  const rig = badgeRig()
  const open = ask(rig.store, 'Which release?', rig.at())
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([1])
  const oldAt = rig.at()

  rig.store.ownerStatus({ uids: [open.uid], to: 'done' }, OWNER, rig.at())
  rig.setNow(oldAt - 60 * 60 * 1000)
  const current = rig.store.needsYou([BOT.botId], rig.at())
  rig.emit({
    kinds: ['items'],
    needsYou: { ...current, at: rig.at(), counts: { bot: 9 } }
  })
  await rig.flush()
  expect(rig.applied).toEqual([1, 0])
  expect(rig.label()).toBe('')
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

it('accepts a notice after the count reads are exhausted', async () => {
  const rig = badgeRig()
  ask(rig.store, 'Which release?', rig.at())
  rig.failNextReads(4)
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([])

  await rig.fireSnooze()
  await rig.fireSnooze()
  await rig.fireSnooze()
  expect(rig.scheduledDelay()).toBeNull()

  rig.emitNeedsYou()
  expect(rig.applied).toEqual([1])
  expect(rig.label()).toBe('1')
  rig.stop()
})

it('clears the badge when the last bot is deleted and retries a failed read', async () => {
  const rig = badgeRig()
  ask(rig.store, 'Which release?', rig.at())
  rig.failNextReads(1)
  rig.badge.start()
  await rig.flush()
  expect(rig.applied).toEqual([])
  expect(rig.scheduledDelay()).toBe(2_000)

  await rig.fireSnooze()
  expect(rig.applied).toEqual([1])

  rig.dropCatalog()
  await rig.flush()
  expect(rig.applied).toEqual([1, 0])
  expect(rig.label()).toBe('')
  rig.stop()
})
