import { useCallback, useSyncExternalStore } from 'react'
import type { BotGroupItemsScope } from '../../../src/shared/bots/groups/bot-group-items-scope'
import {
  normalizeBotGroupItemsEverywhere,
  withBotGroupItemsScope
} from '../../../src/shared/bots/groups/bot-group-items-scope-choice'
import { botHostKey } from '../../../src/shared/bots/hosts/bot-host-key'
import { createListenerSet } from '../../../src/shared/collections/listener-set'
import { createStoredSetting } from '../storage/create-stored-setting'
import { persistMirrored } from '../storage/mirrored-storage-keys'

const everywhere = createStoredSetting<string[]>({
  key: 'orca:botGroupItemsEverywhere',
  decode: (raw) => normalizeBotGroupItemsEverywhere(JSON.parse(raw ?? '[]')),
  encode: JSON.stringify,
  write: persistMirrored
})

let stored: readonly string[] = []
// This launch's picks lead what storage holds: an older app shell refuses a page's write of this key.
const picks = new Map<string, BotGroupItemsScope>()
let writes: Promise<void> = Promise.resolve()
const listeners = createListenerSet()

function subscribe(listener: () => void): () => void {
  void everywhere.load().then((keys) => {
    stored = keys
    listeners.notify()
  })
  return listeners.subscribe(listener)
}

function setScope(key: string, scope: BotGroupItemsScope): void {
  picks.set(key, scope)
  listeners.notify()
  // Read before each write, so a group picked in another page is kept.
  writes = writes
    .then(async () => everywhere.save(withBotGroupItemsScope(await everywhere.load(), key, scope)))
    .catch(() => {})
}

/** The group's Items scope on this phone: its own work until Everywhere is picked, then as last picked. */
export function useBotGroupItemsScope(hostKey: string, groupId: string) {
  const key = botHostKey(hostKey, groupId)
  const read = (): BotGroupItemsScope => picks.get(key) ?? (stored.includes(key) ? 'all' : 'group')
  return {
    scope: useSyncExternalStore(subscribe, read, read),
    setScope: useCallback((scope: BotGroupItemsScope) => setScope(key, scope), [key])
  }
}
