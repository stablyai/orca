import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  usePluginPanelsStore,
  ensurePluginPanelsLoaded,
  isLivePlugin
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  PLUGIN_CHAT_LINK_RESOLVE_LIMIT,
  type PluginChatLinkAnswer,
  type PluginChatLinkRequest
} from '../../../../../../shared/plugins/contributions/plugin-chat-link-contribution'
import {
  compilePluginChatLink,
  type PluginChatLinkMatcher
} from '../../../../../../shared/plugins/contributions/plugin-chat-link-matcher'
import type { PluginHostListEntry } from '../../../../../../shared/plugins/plugin-list-entry'

const NO_MATCHERS: readonly PluginChatLinkMatcher[] = []

/** Compiled `contributes.chatLinks` of every live plugin with a worker; stable while the list is. */
export function usePluginChatLinkMatchers(enabled: boolean): readonly PluginChatLinkMatcher[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  useEffect(() => ensurePluginPanelsLoaded(), [])
  return useMemo(() => (enabled ? collectMatchers(plugins) : NO_MATCHERS), [enabled, plugins])
}

let lastKey = ''
let lastMatchers: readonly PluginChatLinkMatcher[] = []

// Why cached by content: a list refresh with the same links must not re-render every message.
function collectMatchers(
  plugins: readonly PluginHostListEntry[]
): readonly PluginChatLinkMatcher[] {
  const declared = plugins
    .filter((plugin) => isLivePlugin(plugin) && plugin.hasWorker && plugin.chatLinks?.length)
    .flatMap((plugin) =>
      (plugin.chatLinks ?? []).map((link) => ({ pluginKey: plugin.pluginKey, ...link }))
    )
  const key = JSON.stringify(declared.map((link) => [link.pluginKey, link.id, link.pattern]))
  if (key !== lastKey) {
    lastKey = key
    lastMatchers = declared.flatMap(
      (link) => compilePluginChatLink(link.pluginKey, link.id, link.pattern) ?? []
    )
  }
  return lastMatchers
}

export async function requestPluginChatLink(
  pluginKey: string,
  request: PluginChatLinkRequest
): Promise<PluginChatLinkAnswer> {
  const chatLink = window.api?.plugins?.chatLink
  if (!chatLink) {
    throw new Error('this Orca cannot reach plugin chat links')
  }
  return chatLink({ pluginKey, request })
}

// ---- Which matched texts name something real (`resolve`), batched per link and workspace ----

type Known = 'yes' | 'no' | 'pending'
const RESOLVE_MAX_AGE_MS = 60_000
const known = new Map<string, { state: Known; at: number }>()
const queued = new Map<
  string,
  { pluginKey: string; linkId: string; workspaceId: string | null; texts: Set<string> }
>()
const listeners = new Set<() => void>()
let flushTimer: ReturnType<typeof setTimeout> | undefined
let version = 0

function scopeKey(pluginKey: string, linkId: string, workspaceId: string | null): string {
  return `${pluginKey}\u0000${linkId}\u0000${workspaceId ?? ''}`
}

function settle(scope: string, texts: readonly string[], answer: (text: string) => Known): void {
  const at = Date.now()
  for (const text of texts) {
    known.set(`${scope}\u0000${text}`, { state: answer(text), at })
  }
  version += 1
  listeners.forEach((listener) => listener())
}

function flush(): void {
  flushTimer = undefined
  const batches = [...queued.entries()]
  queued.clear()
  for (const [scope, batch] of batches) {
    const texts = [...batch.texts]
    for (let start = 0; start < texts.length; start += PLUGIN_CHAT_LINK_RESOLVE_LIMIT) {
      const slice = texts.slice(start, start + PLUGIN_CHAT_LINK_RESOLVE_LIMIT)
      requestPluginChatLink(batch.pluginKey, {
        link: batch.linkId,
        kind: 'resolve',
        texts: slice,
        workspaceId: batch.workspaceId
      })
        .then((answer) => {
          const list = answer.kind === 'resolve' ? answer.known : []
          const yes = list === null ? null : new Set(list)
          settle(scope, slice, (text) => (yes === null || yes.has(text) ? 'yes' : 'no'))
        })
        // Why plain on failure: a link that might point nowhere is worse than plain text.
        .catch(() => settle(scope, slice, () => 'no'))
    }
  }
}

function lookup(
  pluginKey: string,
  linkId: string,
  workspaceId: string | null,
  text: string
): Known {
  const scope = scopeKey(pluginKey, linkId, workspaceId)
  const entry = known.get(`${scope}\u0000${text}`)
  if (entry && (entry.state === 'pending' || Date.now() - entry.at < RESOLVE_MAX_AGE_MS)) {
    return entry.state
  }
  known.set(`${scope}\u0000${text}`, { state: entry?.state ?? 'pending', at: Date.now() })
  const batch = queued.get(scope) ?? { pluginKey, linkId, workspaceId, texts: new Set<string>() }
  batch.texts.add(text)
  queued.set(scope, batch)
  // Why a short delay: a message's links (and a streaming reply's next ones) ask together.
  flushTimer ??= setTimeout(flush, 30)
  return entry?.state ?? 'pending'
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether the plugin says `text` names something; 'pending' until it answers. */
export function usePluginChatLinkKnown(
  pluginKey: string,
  linkId: string,
  workspaceId: string | null,
  text: string
): Known {
  useSyncExternalStore(subscribe, () => version)
  return lookup(pluginKey, linkId, workspaceId, text)
}
