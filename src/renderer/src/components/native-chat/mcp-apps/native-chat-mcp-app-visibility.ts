import { useCallback, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createListenerSet } from '#shared/collections/listener-set'
import type { NativeChatMcpAppRef } from '#shared/native-chat/mcp-apps/native-chat-mcp-app'
import { isToolCallBlock, type NativeChatBlock } from '#shared/native-chat/native-chat-types'
import type { NativeChatGlobalSettings } from '#shared/native-chat/settings/native-chat-appearance-settings'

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

// Apps opened by hand while their kind stays hidden, each with its server. The transcript's fold reads them too, so an
// app in use is not folded away as its turn ends.
let openedApps: ReadonlyMap<string, string> = new Map()
const openedListeners = createListenerSet()
const readOpenedApps = (): ReadonlyMap<string, string> => openedApps

function publishOpenedApps(next: ReadonlyMap<string, string>): void {
  if (next.size !== openedApps.size) {
    openedApps = next
    openedListeners.notify()
  }
}

export function openNativeChatMcpApps(apps: readonly NativeChatMcpAppRef[], open: boolean): void {
  const next = new Map(openedApps)
  for (const app of apps) {
    const key = nativeChatMcpAppKey(app)
    void (open ? next.set(key, app.server) : next.delete(key))
  }
  publishOpenedApps(next)
}

/** Closes what was opened by hand from one server, in every chat. */
export function closeNativeChatMcpAppsOf(server: string): void {
  publishOpenedApps(new Map([...openedApps].filter(([, from]) => from !== server)))
}

let hiddenServersWrite: Promise<void> = Promise.resolve()

/** Runs once earlier changes to the hidden servers are saved, so each builds on the last one's list. */
export function afterHiddenMcpAppServersWrite(write: () => void | Promise<void>): void {
  hiddenServersWrite = hiddenServersWrite.then(write).catch(() => {})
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
