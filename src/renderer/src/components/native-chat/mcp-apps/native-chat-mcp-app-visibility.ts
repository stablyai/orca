import { useCallback, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createListenerSet } from '../../../../../shared/collections/listener-set'
import type { NativeChatMcpAppRef } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  isToolCallBlock,
  type NativeChatBlock
} from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatGlobalSettings } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'

type McpAppSettings =
  | Pick<NativeChatGlobalSettings, 'nativeChatMcpApps' | 'nativeChatHiddenMcpAppServers'>
  | null
  | undefined

const NO_SERVERS: readonly string[] = []

/** Only explicit OFF leaves every app closed until the person opens it. */
export function nativeChatOpensMcpApps(settings: McpAppSettings): boolean {
  return settings?.nativeChatMcpApps !== false
}

export function nativeChatHiddenMcpAppServers(settings: McpAppSettings): readonly string[] {
  const servers = settings?.nativeChatHiddenMcpAppServers
  return Array.isArray(servers) ? servers : NO_SERVERS
}

/** Whether a server's apps open by themselves. */
export function nativeChatOpensMcpAppsOf(settings: McpAppSettings, server: string): boolean {
  return (
    nativeChatOpensMcpApps(settings) && !nativeChatHiddenMcpAppServers(settings).includes(server)
  )
}

export function nativeChatMcpAppKey(app: NativeChatMcpAppRef): string {
  return JSON.stringify([app.itemId, app.server, app.tool, app.resourceUri, app.version])
}

export function nativeChatMcpAppsOf(blocks: readonly NativeChatBlock[]): NativeChatMcpAppRef[] {
  return blocks.flatMap((block) => (isToolCallBlock(block) && block.mcpApp ? [block.mcpApp] : []))
}

// Apps opened by hand while their kind stays hidden. The transcript's fold reads them too, so an
// app in use is not folded away as its turn ends.
let openedApps: ReadonlySet<string> = new Set()
const openedListeners = createListenerSet()
const readOpenedApps = (): ReadonlySet<string> => openedApps

export function openNativeChatMcpApps(apps: readonly NativeChatMcpAppRef[], open: boolean): void {
  const changed = apps.map(nativeChatMcpAppKey).filter((key) => openedApps.has(key) !== open)
  if (changed.length === 0) {
    return
  }
  const next = new Set(openedApps)
  for (const key of changed) {
    void (open ? next.add(key) : next.delete(key))
  }
  openedApps = next
  openedListeners.notify()
}

/** Whether an app is on screen: its kind opens by itself, or the person opened this one. */
export function useNativeChatMcpAppShown(): (app: NativeChatMcpAppRef) => boolean {
  const opensApps = useAppStoreKey('settings', nativeChatOpensMcpApps)
  // Every settings change brings a new array; the same servers must not rebuild the transcript.
  const hiddenServers = useAppStoreKey('settings', useShallow(nativeChatHiddenMcpAppServers))
  const opened = useSyncExternalStore(openedListeners.subscribe, readOpenedApps)
  return useCallback(
    (app) =>
      (opensApps && !hiddenServers.includes(app.server)) || opened.has(nativeChatMcpAppKey(app)),
    [hiddenServers, opened, opensApps]
  )
}
