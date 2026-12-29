import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  usePluginPanelsStore,
  ensurePluginPanelsLoaded,
  isLivePlugin
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  PLUGIN_CHAT_LINK_RESOLVE_LIMIT,
  type PluginChatLinkAnswer,
  type PluginChatLinkRequest
} from '#shared/plugins/contributions/plugin-chat-link-contribution'
import {
  compilePluginChatLink,
  type PluginChatLinkMatcher
} from '#shared/plugins/contributions/plugin-chat-link-matcher'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'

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

/** 'unanswered': the ask failed, so a new link stays plain and a drawn one is left as it is. */
type Known = 'yes' | 'no' | 'pending' | 'unanswered'
/** How long an answer serves new links; a link already drawn keeps its answer while mounted. */
const RESOLVE_MAX_AGE_MS = 60_000
const RESOLVE_MAX_RETRIES = 5
const known = new Map<string, { state: Known; at: number }>()
const queued = new Map<string, Scope & { texts: Set<string> }>()
const listeners = new Set<() => void>()
let flushTimer: ReturnType<typeof setTimeout> | undefined
/** Mounted links per resolve key: a retry asks only for texts someone still shows. */
const wanted = new Map<string, number>()

/** `revision` changes with the plugin's code, so an old worker's answers are never read again. */
type Scope = { pluginKey: string; linkId: string; workspaceId: string | null; revision: string }

function scopeKey({ pluginKey, linkId, workspaceId, revision }: Scope): string {
  return `${pluginKey}\u0000${linkId}\u0000${workspaceId ?? ''}\u0000${revision}`
}

/** Changes with an update (version, content hash) and with a dev folder's edits. */
export function usePluginChatLinkRevision(pluginKey: string): string {
  return usePluginPanelsStore((state) => {
    const plugin = state.plugins.find((entry) => entry.pluginKey === pluginKey)
    return plugin
      ? `${plugin.version} ${plugin.source?.contentHash ?? ''} ${plugin.devChangeCount ?? ''}`
      : ''
  })
}

function settle(scope: string, texts: readonly string[], answer: (text: string) => Known): void {
  const at = Date.now()
  for (const text of texts) {
    known.set(`${scope}\u0000${text}`, { state: answer(text), at })
  }
  listeners.forEach((listener) => listener())
}

function isWanted(key: string, text: string): boolean {
  return wanted.has(`${key}\u0000${text}`)
}

/** `attempt` belongs to this batch: other batches of the same scope never spend its retries. */
function ask(scope: Scope, texts: readonly string[], attempt = 0): void {
  const key = scopeKey(scope)
  requestPluginChatLink(scope.pluginKey, {
    link: scope.linkId,
    kind: 'resolve',
    texts: [...texts],
    workspaceId: scope.workspaceId
  })
    .then((answer) => {
      const list = answer.kind === 'resolve' ? answer.known : []
      const yes = list === null ? null : new Set(list)
      settle(key, texts, (text) => (yes === null || yes.has(text) ? 'yes' : 'no'))
    })
    // Why plain on failure: a link that might point nowhere is worse than plain text. A worker
    // that is still starting fails the first ask, so ask again, backing off to the max age.
    .catch((error: unknown) => {
      console.warn(`[orca] chat link ${scope.linkId} resolve failed:`, error)
      settle(key, texts, () => 'unanswered')
      if (attempt >= RESOLVE_MAX_RETRIES) {
        return
      }
      setTimeout(
        () => {
          const shown = texts.filter((text) => isWanted(key, text))
          if (shown.length > 0) {
            ask(scope, shown, attempt + 1)
          }
        },
        Math.min(2_000 * 2 ** (attempt + 1), RESOLVE_MAX_AGE_MS)
      )
    })
}

/** Drops expired answers no mounted link shows, so closed chats do not pile up. */
function forgetUnshown(): void {
  for (const [key, entry] of known) {
    if (!wanted.has(key) && Date.now() - entry.at >= RESOLVE_MAX_AGE_MS) {
      known.delete(key)
    }
  }
}

function flush(): void {
  flushTimer = undefined
  forgetUnshown()
  const batches = [...queued.values()]
  queued.clear()
  for (const batch of batches) {
    const key = scopeKey(batch)
    // Why filtered: a chat closed within the batching delay must not send its text to the worker.
    const texts = [...batch.texts].filter((text) => {
      if (isWanted(key, text)) {
        return true
      }
      known.delete(`${key}\u0000${text}`)
      return false
    })
    for (let start = 0; start < texts.length; start += PLUGIN_CHAT_LINK_RESOLVE_LIMIT) {
      ask(batch, texts.slice(start, start + PLUGIN_CHAT_LINK_RESOLVE_LIMIT))
    }
  }
}

/** Queues a resolve for `text` unless a fresh or pending answer exists. */
function request(scope: Scope, text: string): void {
  const key = scopeKey(scope)
  const entry = known.get(`${key}\u0000${text}`)
  if (entry && (entry.state === 'pending' || Date.now() - entry.at < RESOLVE_MAX_AGE_MS)) {
    return
  }
  // Why not the old answer: a link on screen keeps its own, and a new one waits for a fresh one.
  known.set(`${key}\u0000${text}`, { state: 'pending', at: Date.now() })
  const batch = queued.get(key) ?? { ...scope, texts: new Set<string>() }
  batch.texts.add(text)
  queued.set(key, batch)
  // Why a short delay: a message's links (and a streaming reply's next ones) ask together.
  flushTimer ??= setTimeout(flush, 30)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** An expired answer counts as none: the first render of a new link must not take it. */
function freshState(key: string): Known {
  const entry = known.get(key)
  return entry && Date.now() - entry.at < RESOLVE_MAX_AGE_MS ? entry.state : 'pending'
}

/** Whether the plugin says `text` names something; 'pending' until it answers. */
export function usePluginChatLinkKnown(
  pluginKey: string,
  linkId: string,
  workspaceId: string | null,
  text: string
): 'yes' | 'no' | 'pending' {
  const revision = usePluginChatLinkRevision(pluginKey)
  // Why the state is the snapshot: React Compiler memoizes plain calls on unchanged arguments.
  const link = `${pluginKey}\u0000${linkId}\u0000${workspaceId ?? ''}\u0000${text}`
  const key = `${scopeKey({ pluginKey, linkId, workspaceId, revision })}\u0000${text}`
  const state = useSyncExternalStore(subscribe, () => freshState(key))
  useEffect(() => {
    wanted.set(key, (wanted.get(key) ?? 0) + 1)
    request({ pluginKey, linkId, workspaceId, revision }, text)
    return () => {
      const left = (wanted.get(key) ?? 1) - 1
      if (left > 0) {
        wanted.set(key, left)
      } else {
        wanted.delete(key)
      }
    }
  }, [key, pluginKey, linkId, workspaceId, revision, text])
  // Why kept per link: another mount's later ask must not turn a link on screen back into text.
  // Only a plugin's new version saying no does that, and until it answers the link stays.
  const [shown, setShown] = useState<{ link: string; key: string } | null>(null)
  if (state === 'yes' && shown?.key !== key) {
    setShown({ link, key })
  } else if (state === 'no' && shown && shown.key !== key) {
    setShown(null)
  }
  if (shown?.link === link) {
    return 'yes'
  }
  return state === 'unanswered' ? 'no' : state
}
