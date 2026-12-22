import { useEffect, useMemo, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { foldSearchText } from '../../../../../shared/locale-lowercase-index'
import {
  THREAD_SEARCH_MAX_CHATS,
  type ThreadSearchChat,
  type ThreadSearchResult
} from '../../../../../shared/rpc-contract/threads/thread-search-params'
import type { SavedThread, SidebarThread } from './thread-record'

const DEBOUNCE_MS = 250
const TIMEOUT_MS = 60_000

function savedChat(key: string, { chat, provider, agent, cwd }: SavedThread) {
  return chat
    ? { key, sessionId: chat }
    : provider
      ? { key, agent, providerSessionId: provider, cwd }
      : null
}

async function searchHost(
  host: ExecutionHostId,
  query: string,
  chats: ThreadSearchChat[],
  signal: AbortSignal
): Promise<ThreadSearchResult> {
  const target = ipcOrRuntimeTargetForHostId(host)
  const searched = chats.slice(0, THREAD_SEARCH_MAX_CHATS)
  // An older or unreachable host finds nothing, and the count says so.
  const none = { matches: [], unreadable: searched.length }
  const result = target
    ? await callRuntimeRpc<ThreadSearchResult>(
        target,
        'threads.search',
        { query, chats: searched },
        { signal, abortableLocal: true, timeoutMs: TIMEOUT_MS, suppressFeatureInteraction: true }
      ).catch(() => none)
    : none
  return { ...result, unreadable: result.unreadable + chats.length - searched.length }
}

/** Threads whose title or conversation holds the words, asked of the host that keeps each one. */
export function useThreadSearch(
  threads: readonly SidebarThread[],
  records: Pick<ReadonlyMap<string, SavedThread>, 'get'>
) {
  const [query, setQuery] = useState('')
  const words = query.trim()
  const [answer, setAnswer] = useState<{
    words: string
    found: ReadonlySet<string>
    unreadable: number
  } | null>(null)
  const chats = useMemo(() => {
    if (!words) {
      return ''
    }
    const byHost: Record<string, ThreadSearchChat[]> = {}
    for (const { paneKey } of threads) {
      const record = records.get(paneKey)
      const chat = record && savedChat(paneKey, record)
      if (chat) {
        byHost[record.host] = [...(byHost[record.host] ?? []), chat]
      }
    }
    return JSON.stringify(byHost)
  }, [words, threads, records])
  useEffect(() => {
    if (!words) {
      setAnswer(null)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      const hosts = Object.entries<ThreadSearchChat[]>(JSON.parse(chats))
      void Promise.all(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys are records' hosts.
        hosts.map(([host, asked]) => searchHost(host as ExecutionHostId, words, asked, signal))
      ).then((results) => {
        if (!signal.aborted) {
          setAnswer({
            words,
            found: new Set(results.flatMap(({ matches }) => matches)),
            unreadable: results.reduce((sum, { unreadable }) => sum + unreadable, 0)
          })
        }
      })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [words, chats])
  const found = useMemo(() => {
    if (!words) {
      return null
    }
    const folded = foldSearchText(words)
    // While more is typed, the last answer still bounds what can match.
    const said = answer && words.startsWith(answer.words) ? answer.found : null
    return (thread: SidebarThread) =>
      foldSearchText(thread.paneTitle).includes(folded) || said?.has(thread.paneKey) === true
  }, [words, answer])
  return {
    query,
    setQuery,
    /** Null when nothing is typed. */
    found,
    pending: words !== '' && answer?.words !== words,
    unreadable: answer?.unreadable ?? 0
  }
}
