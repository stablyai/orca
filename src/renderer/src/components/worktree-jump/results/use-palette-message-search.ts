import {
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState
} from 'react'
import { aiVaultAgentLabel } from '#shared/ai-vault/contracts/ai-vault-types'
import { SESSION_SEARCH_LIMIT_MAX } from '#shared/ai-vault/search/ai-vault-search-limit'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import { aiVaultSearchQueryHasWords } from '#shared/ai-vault/search/ai-vault-search-title-match'
import type {
  AiVaultSearchHit,
  AiVaultSearchResponse
} from '#shared/ai-vault/search/ai-vault-search-types'
import { createCoalescingKeyedRunner } from '#shared/concurrency/coalescing-keyed-runner'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { preparePaletteQuery } from '#shared/palette-match/palette-query'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'
import type { ChatMessageSearchOutcome } from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { foldName, paletteChatId, type PaletteChat } from '@/components/cmd-j/palette-chat-names'
import { useAiVaultSearch } from '@/components/right-sidebar/ai-vault/search/use-ai-vault-search'
import {
  rememberSessionSearchConsent,
  useSessionSearchConsent
} from '@/runtime/hosts/connections/session-search-consent'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'

const DEBOUNCE_MS = 120
const SLOW_MS = 300
/** After the first computer's matches, how long the others may still be ranked among them. */
const OTHERS_MS = 250
/** Then names take the rows kept for messages. Later matches are still added. */
const KEEP_ROWS_MS = 1_000
/** Then a computer counts as not answering, and the palette stops saying that it searches. */
const NOT_ANSWERING_MS = 5_000
const SLOW_OUTCOME_MS = 500

type Send = typeof window.api.aiVault.searchSessions
/** One text in one opening of the palette. */
type Asked = { query: string; openingKey: number }
type Answer = { hits: readonly AiVaultSearchHit[]; hasMore: boolean; failed: boolean }
const NO_ANSWERS: ReadonlyMap<ExecutionHostId, Answer> = new Map()
const NO_CHATS: readonly PaletteChat[] = []

/** One computer's search, so a slow one never holds up another. */
export function HostMessageSearch({
  asked,
  hostId,
  expanded,
  send,
  onAnswer
}: {
  asked: Asked
  hostId: ExecutionHostId
  expanded: number
  send: Send
  onAnswer: (asked: Asked, hostId: ExecutionHostId, answer: Answer) => void
}): null {
  const request = useMemo(
    () => ({
      query: asked.query,
      freshness: 'indexed' as const,
      titles: false,
      limit: SESSION_SEARCH_LIMIT_MAX
    }),
    [asked]
  )
  const search = useAiVaultSearch(request, hostId, '', DEBOUNCE_MS, send)
  const { answered, hits, response } = search
  useLayoutEffect(() => {
    if (answered) {
      const failed = response?.kind !== 'results'
      onAnswer(asked, hostId, { hits, hasMore: !failed && response.page.hasMore, failed })
    }
  }, [answered, asked, hits, hostId, onAnswer, response])
  const loadMore = useEffectEvent(search.loadMore)
  useEffect(() => {
    if (expanded > 0) {
      loadMore()
    }
  }, [expanded])
  return null
}

/** Chats with matching messages: the words as typed first, then as each computer ranked them. */
function chatsWithMatches(
  answers: readonly (readonly [ExecutionHostId, readonly AiVaultSearchHit[]])[],
  query: string
): PaletteChat[] {
  const prepared = preparePaletteQuery(query)
  const phrase = prepared.state === 'ready' ? prepared.normalized : query
  return answers
    .flatMap(([hostId, hits]) =>
      hits.flatMap(({ structuredSession, evidence, agent, title, updatedAt }, order) => {
        if (!structuredSession || (evidence?.role !== 'user' && evidence?.role !== 'assistant')) {
          return []
        }
        const { sessionId, workspaceId } = structuredSession
        const excerpt = evidence.snippet
        const chat: PaletteChat = {
          id: paletteChatId(hostId, sessionId),
          hostId,
          sessionId,
          workspaceId,
          name: title.trim() || aiVaultAgentLabel(agent),
          agent: structuredSession.agent ?? agent,
          updatedAt: Date.parse(updatedAt ?? '') || 0,
          excerpt
        }
        const hasPhrase = foldName(excerpt.replace(/\[\[|\]\]/g, '')).includes(phrase)
        return [{ chat, order: hasPhrase ? order : order + SESSION_SEARCH_LIMIT_MAX * 100 }]
      })
    )
    .sort((a, b) => a.order - b.order)
    .map(({ chat }) => chat)
}

/** Per computer one search runs and only the newest waits, also while someone types on. */
function createSender(
  onSlow: () => void,
  countOutcome: (outcome: ChatMessageSearchOutcome, slow: boolean) => void
): { send: Send; ask: (query: string) => void } {
  let latest = { query: '', at: 0 }
  const run = createCoalescingKeyedRunner<AiVaultSearchResponse>()
  const send: Send = (request, hostId) =>
    run(String(hostId), 'latest', async () => {
      const isCurrent = (): boolean => request.query === latest.query
      if (!isCurrent()) {
        throw new Error('superseded')
      }
      const timer = setTimeout(onSlow, SLOW_MS)
      let outcome: ChatMessageSearchOutcome | null = 'failed'
      try {
        const response = await window.api.aiVault.searchSessions(request, hostId)
        if (response.kind !== 'unavailable') {
          outcome = 'completed'
        } else if (response.reason === 'disabled') {
          outcome = null
          const host = parseExecutionHostId(hostId)
          if (host?.kind === 'runtime') {
            rememberSessionSearchConsent(host.environmentId, false)
          }
        }
        return response
      } finally {
        clearTimeout(timer)
        if (outcome && !request.cursor && isCurrent()) {
          countOutcome(outcome, performance.now() - latest.at > SLOW_OUTCOME_MS)
        }
      }
    })
  const ask = (query: string): void => {
    latest = { query, at: performance.now() }
  }
  return { send, ask }
}

/** Searches inside messages on the computers whose owner turned history search on, and no others. */
export function usePaletteMessageSearch({
  query,
  openingKey,
  hostIds,
  expanded,
  settings,
  runtimeStatusByEnvironmentId,
  countOutcome
}: Pick<WorktreeJumpPaletteStoreState, 'settings' | 'runtimeStatusByEnvironmentId'> & {
  query: string
  openingKey: number
  hostIds: readonly ExecutionHostId[]
  expanded: number
  countOutcome: (outcome: ChatMessageSearchOutcome, slow: boolean) => void
}) {
  const environmentIds = useMemo(
    () =>
      hostIds.flatMap((hostId) => {
        const host = parseExecutionHostId(hostId)
        // Neither the question nor a search may start a sleeping computer.
        return host?.kind === 'runtime' &&
          runtimeHostContactForEntry(runtimeStatusByEnvironmentId.get(host.environmentId))
            .verdict === 'live'
          ? [host.environmentId]
          : []
      }),
    [hostIds, runtimeStatusByEnvironmentId]
  )
  const consent = useSessionSearchConsent(environmentIds)
  const localEnabled = !isWebClientLocation() && resolveAiVaultSearchSettings(settings).enabled
  const hosts = useMemo(
    () =>
      hostIds.filter((hostId) => {
        const host = parseExecutionHostId(hostId)
        return host?.kind === 'runtime'
          ? consent.has(host.environmentId)
          : hostId === LOCAL_EXECUTION_HOST_ID && localEnabled
      }),
    [consent, hostIds, localEnabled]
  )
  const asked = useMemo<Asked>(() => ({ query, openingKey }), [query, openingKey])
  const active =
    hosts.length > 0 &&
    preparePaletteQuery(query).state === 'ready' &&
    aiVaultSearchQueryHasWords(query)

  const [answers, setAnswers] = useState<{ asked: Asked; byHost: typeof NO_ANSWERS } | null>(null)
  const byHost = answers?.asked === asked ? answers.byHost : NO_ANSWERS
  const [deadline, setDeadline] = useState<{ asked: Asked; over: boolean } | null>(null)
  const passed = deadline?.asked === asked ? deadline : null
  const done = active && hosts.every((hostId) => byHost.has(hostId))
  if (done && !passed?.over) {
    setDeadline({ asked, over: true })
  }
  const settled = done || passed !== null
  const searching = active && !done && !passed?.over
  // Kept from one key to the next until the last words are answered, so the notice never blinks.
  const [slow, setSlow] = useState(false)
  if (slow && !searching) {
    setSlow(false)
  }
  const hasMatches = byHost.values().some(({ failed }) => !failed)
  useEffect(() => {
    if (!searching) {
      return
    }
    const timers = [
      setTimeout(
        () => setDeadline((last) => (last?.asked === asked ? last : { asked, over: false })),
        DEBOUNCE_MS + KEEP_ROWS_MS
      ),
      setTimeout(() => setDeadline({ asked, over: true }), DEBOUNCE_MS + NOT_ANSWERING_MS)
    ]
    return () => timers.forEach(clearTimeout)
  }, [asked, searching])
  useEffect(() => {
    if (!hasMatches || !searching) {
      return
    }
    const timer = setTimeout(() => setDeadline({ asked, over: true }), OTHERS_MS)
    return () => clearTimeout(timer)
  }, [asked, hasMatches, searching])

  const [{ send, ask }] = useState(() => createSender(() => setSlow(true), countOutcome))
  useLayoutEffect(() => ask(active ? asked.query : ''), [active, ask, asked])
  const onAnswer = useCallback(
    (answered: Asked, hostId: ExecutionHostId, answer: Answer) =>
      // Typing goes before drawing an answer.
      startTransition(() =>
        setAnswers((last) => ({
          asked: answered,
          byHost: new Map(last?.asked === answered ? last.byHost : NO_ANSWERS).set(hostId, answer)
        }))
      ),
    []
  )
  const chats = useMemo(
    () =>
      active && settled
        ? chatsWithMatches(
            hosts.map((hostId) => [hostId, byHost.get(hostId)?.hits ?? []]),
            query
          )
        : NO_CHATS,
    [active, byHost, hosts, query, settled]
  )
  return {
    state: active ? (settled ? ('settled' as const) : ('waiting' as const)) : ('off' as const),
    chats,
    hasMore: hosts.some((hostId) => byHost.get(hostId)?.hasMore),
    searching,
    slow: slow && searching,
    /** Rendered beside the palette; each draws nothing. */
    searches: active ? hosts.map((hostId) => ({ asked, hostId, expanded, send, onAnswer })) : []
  }
}
