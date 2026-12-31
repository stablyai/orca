import { createContext, useContext, useEffect, useMemo } from 'react'
import { BookOpen, Database, Plug, Plus } from 'lucide-react'
import {
  ensurePluginPanelsLoaded,
  isLivePlugin,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { PluginContributionIcon } from '@/components/shared/PluginContributionIcon'
import type { HostChatActivity } from '#shared/plugins/contributions/plugin-chat-activity'
import type { NativeChatMcpIdentity } from '#shared/native-chat/tools/native-chat-tool-identity'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'

type Entry = {
  glyph: HostChatActivity['glyph']
  icon?: string
  label: string
  detail?: string
  write?: boolean
}
type Index = Map<string, Entry | null>
const key = (a: string, b: string) => JSON.stringify([a, b])

export function indexPluginActivity(
  plugins: readonly {
    pluginKey: string
    chatActivity?: HostChatActivity
    images?: { icon?: { url: string } }
  }[]
) {
  const tools: Index = new Map()
  const notices: Index = new Map()
  for (const plugin of plugins) {
    const activity = plugin.chatActivity
    if (!activity) {
      continue
    }
    const style = { glyph: activity.glyph, icon: plugin.images?.icon?.url }
    for (const row of activity.tools) {
      const id = key(plugin.pluginKey, key(row.server, row.tool))
      tools.set(id, tools.has(id) ? null : { ...style, label: row.label, write: row.write })
    }
    for (const row of activity.contexts) {
      const id = key(activity.source, row.event)
      notices.set(id, notices.has(id) ? null : { ...style, label: row.label, detail: row.detail })
    }
  }
  return { tools, notices }
}

export const PluginChatActivityContext = createContext<ReturnType<
  typeof indexPluginActivity
> | null>(null)

export function PluginChatActivityProvider({ children }: { children: React.ReactNode }) {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  useEffect(() => {
    ensurePluginPanelsLoaded()
  }, [])
  const index = useMemo(
    () =>
      indexPluginActivity(
        plugins.filter((plugin) => isLivePlugin(plugin) && !plugin.needsReconsent)
      ),
    [plugins]
  )
  return (
    <PluginChatActivityContext.Provider value={index}>
      {children}
    </PluginChatActivityContext.Provider>
  )
}

export function usePluginTool(identity?: NativeChatMcpIdentity) {
  const index = useContext(PluginChatActivityContext)
  const owner = identity?.plugin
  return owner && index?.tools.get(key(owner.key, key(owner.server, identity.tool)))
}

export function PluginActivityIcon({ entry }: { entry: Entry }) {
  const fallback = entry.glyph === 'book' ? BookOpen : entry.glyph === 'database' ? Database : Plug
  return (
    <span className="relative inline-flex size-3.5 shrink-0" aria-hidden>
      <PluginContributionIcon url={entry.icon} fallback={fallback} className="size-3.5" />
      {entry.write && (
        <Plus
          className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-chat-pane text-chat-foreground"
          strokeWidth={3}
        />
      )}
    </span>
  )
}

export function PluginContextNotice({
  source,
  event,
  timestamp,
  messageId,
  text
}: {
  source: string
  event: string
  timestamp?: number | null
  messageId?: string
  text: string
}) {
  const entry = useContext(PluginChatActivityContext)?.notices.get(key(source, event))
  const label = entry ? `${source} · ${entry.label}` : text
  return (
    <NativeChatEventRow
      label={label}
      icon={
        entry ? <PluginActivityIcon entry={entry} /> : <Plug aria-hidden className="size-3.5" />
      }
      timestamp={timestamp}
      disclosureKey={messageId}
      details={entry?.detail}
    >
      {label}
    </NativeChatEventRow>
  )
}
