import { useContext, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import type { NativeChatMcpAppRef } from '#shared/native-chat/mcp-apps/native-chat-mcp-app'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { NATIVE_CHAT_MCP_APPS_SETTING_SECTION_ID } from '@/components/settings/chat/native-chat-mcp-apps-setting-target'
import { hideNativeChatCardKind } from '../messages/disclosure/native-chat-card-kind-hidden-toast'
import { NativeChatTranscriptScrollContext } from '../viewport/scroll/native-chat-transcript-scroll-context'
import {
  afterHiddenMcpAppServersWrite,
  closeNativeChatMcpAppsOf,
  nativeChatHiddenMcpAppServers,
  nativeChatMcpAppsOf,
  nativeChatOpensMcpAppsOf,
  openNativeChatMcpApps,
  useNativeChatMcpAppShown
} from './native-chat-mcp-app-visibility'

/** Shows or hides a run's apps, one button per MCP server. Hiding holds for that server's apps everywhere. */
export function NativeChatMcpAppToggles({
  blocks
}: {
  blocks: readonly NativeChatBlock[]
}): React.JSX.Element | null {
  const owner = useNativeChatVisualOwner()
  const servers = useMemo(
    () => [...Map.groupBy(nativeChatMcpAppsOf(blocks), (app) => app.server)],
    [blocks]
  )
  if (!owner || servers.length === 0) {
    return null
  }
  return (
    <>
      {servers.map(([server, apps]) => (
        <McpAppToggle key={server} server={server} apps={apps} named={servers.length > 1} />
      ))}
    </>
  )
}

function McpAppToggle({
  server,
  apps,
  named
}: {
  server: string
  apps: readonly NativeChatMcpAppRef[]
  /** The run used several servers, so the words tell them apart. */
  named: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const isShown = useNativeChatMcpAppShown()
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const shown = apps.some(isShown)
  const opensByItself = useAppStoreKey('settings', (settings) =>
    nativeChatOpensMcpAppsOf(settings, server)
  )
  const hide = (): void => {
    // Already hidden as a kind: only what this run opened by hand closes.
    if (!opensByItself) {
      openNativeChatMcpApps(apps, false)
      return
    }
    closeNativeChatMcpAppsOf(server)
    afterHiddenMcpAppServersWrite(() => {
      const hidden = nativeChatHiddenMcpAppServers(useAppStore.getState().settings)
      if (hidden.includes(server)) {
        return
      }
      return hideNativeChatCardKind(
        { nativeChatHiddenMcpAppServers: [...hidden, server] },
        NATIVE_CHAT_MCP_APPS_SETTING_SECTION_ID,
        t('components.native-chat.mcpApp.serverHidden', '{{server}} apps now stay hidden', {
          server
        })
      )
    })
  }
  const label = shown
    ? t('components.native-chat.mcpApp.hideServer', 'Hide {{server}} app', { server })
    : t('components.native-chat.mcpApp.showServer', 'Show {{server}} app', { server })
  const hint = opensByItself
    ? t(
        'components.native-chat.mcpApp.hideServerEverywhere',
        'Hide {{server}} apps in every chat',
        {
          server
        }
      )
    : label
  return (
    <button
      type="button"
      className="flex h-6 max-w-48 shrink-0 items-center rounded-md px-1.5 text-xs text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      // No aria-expanded: a turn holding an expanded control stays unfolded when it ends.
      aria-label={hint}
      title={hint}
      onClick={() => {
        if (shown) {
          hide()
          return
        }
        transcriptScroll?.readerLeavesEnd()
        openNativeChatMcpApps(apps, true)
      }}
    >
      <span className="truncate">
        {named
          ? label
          : shown
            ? t('components.native-chat.mcpApp.hide', 'Hide app')
            : t('components.native-chat.mcpApp.show', 'Show app')}
      </span>
    </button>
  )
}
