import {
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { aiVaultAgentLabel } from '#shared/ai-vault/contracts/ai-vault-types'
import { SESSION_SEARCH_LIMIT_MAX } from '#shared/ai-vault/search/ai-vault-search-limit'
import { aiVaultSearchQueryHasWords } from '#shared/ai-vault/search/ai-vault-search-title-match'
import type {
  AiVaultSearchHit,
  AiVaultSearchResponse
} from '#shared/ai-vault/search/ai-vault-search-types'
import { createCoalescingKeyedRunner } from '#shared/concurrency/coalescing-keyed-runner'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { preparePaletteQuery } from '#shared/palette-match/palette-query'
import type { ChatMessageSearchOutcome } from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import { foldName, type PaletteChat } from '@/components/cmd-j/palette-chat-names'
import {
  useAiVaultSearch,
  type AiVaultSearchSend
} from '@/components/right-sidebar/ai-vault/search/use-ai-vault-search'
import { paletteChatId } from '@/lib/workspace/search/palette/palette-chat-id'
import {
  endSessionSearchPermit,
  sessionSearchPermit
} from '@/runtime/hosts/connections/session-search-consent'

const DEBOUNCE_MS = 120
const SLOW_MS = 300
/** After the first computer answered or failed, how long the others may still be ranked among them. */
const OTHERS_MS = 250
/** Then names take the rows kept for messages. Later matches are still added. */
const KEEP_ROWS_MS = 1_000
/** Then a computer counts as not answering, and the palette stops saying that it searches. */
const NOT_ANSWERING_MS = 5_000
/** Pages taken unasked while nothing before them could be listed. */
const EXTRA_PAGES = 2
const SLOW_OUTCOME_MS = 500

/** One text in one opening of the palette. */
type Asked = { query: string; openingKey: number }
type Answer = {
  hits: readonly AiVaultSearchHit[]
  /** Null once a computer has no more. */
  more: AiVaultSearchResponse | null
  /** What it was asked under; it counts only as long as that holds. */
  permit: string
  /** Whether nothing of it may be followed by the next page unasked. */
  mayGoOn: boolean
}
const NO_ANSWERS: ReadonlyMap<ExecutionHostId, Answer> = new Map()
const NO_CHATS: readonly PaletteChat[] = []

/** One computer's search for one text, so a slow one never holds up another. */
export function HostMessageSearch({
  asked,
  hostId,
  permit,
  expanded,
  skipped,
  send,
  onAnswer
}: {
  asked: Asked
  hostId: ExecutionHostId
  permit: string
  expanded: number
  /** An answer of which nothing could be listed, to be followed by the next page. */
  skipped: AiVaultSearchResponse | null
  send: AiVaultSearchSend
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
  const { answered, error, hits, response } = search
  const goneOnFrom = useRef<unknown[]>([])
  useLayoutEffect(() => {
    if (answered) {
      const more = response?.kind === 'results' && response.page.hasMore ? response : null
      const mayGoOn = !error && goneOnFrom.current.length < EXTRA_PAGES
      onAnswer(asked, hostId, { hits, more, permit, mayGoOn })
    }
  }, [answered, asked, error, hits, hostId, onAnswer, permit, response])
  const loadMore = useEffectEvent(search.loadMore)
  useEffect(() => {
    if (expanded > 0) {
      loadMore()
    }
  }, [expanded])
  useEffect(() => {
    if (skipped && skipped === response && !goneOnFrom.current.includes(skipped)) {
      goneOnFrom.current.push(skipped)
      loadMore()
    }
  }, [response, skipped])
  return null
}

/** Chats with matching messages: the words as typed first, then as each computer ranked them. */
function chatsWithMatches(answers: typeof NO_ANSWERS, query: string): PaletteChat[] {
  const prepared = preparePaletteQuery(query)
  const phrase = prepared.state === 'ready' ? prepared.normalized : query
  return [...answers]
    .flatMap(([hostId, { hits, permit }]) =>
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
          excerpt,
          permit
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
): AiVaultSearchSend {
  const run = createCoalescingKeyedRunner<AiVaultSearchResponse>()
  return (request, hostId, isWanted) => {
    const askedAt = performance.now() - DEBOUNCE_MS
    const permit = sessionSearchPermit(hostId)
    return run(hostId, 'latest', async () => {
      const isAllowed = (): boolean => isWanted() && sessionSearchPermit(hostId) === permit
      // Checked now, since the words may have waited while the permit was withdrawn.
      if (!permit || !isAllowed()) {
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
          if (host?.kind === 'runtime' && isAllowed()) {
            endSessionSearchPermit(host.environmentId)
          }
        }
        return response
      } finally {
        clearTimeout(timer)
        if (outcome && !request.cursor && isAllowed()) {
          countOutcome(outcome, performance.now() - askedAt > SLOW_OUTCOME_MS)
        }
      }
    })
  }
}

/** Searches inside messages on the computers that permit it, and no others. */
export function usePaletteMessageSearch({
  query,
  openingKey,
  permits,
  expanded,
  listable,
  countOutcome
}: {
  query: string
  openingKey: number
  permits: ReadonlyMap<ExecutionHostId, string>
  expanded: number
  /** The chats among those found that may have a row. */
  listable: (found: readonly PaletteChat[]) => PaletteChat[]
  countOutcome: (outcome: ChatMessageSearchOutcome, slow: boolean) => void
}) {
  const asked = useMemo<Asked>(() => ({ query, openingKey }), [query, openingKey])
  const active =
    permits.size > 0 &&
    preparePaletteQuery(query).state === 'ready' &&
    aiVaultSearchQueryHasWords(query)

  const [answers, setAnswers] = useState<{ asked: Asked; byHost: typeof NO_ANSWERS } | null>(null)
  const byHost = useMemo(() => {
    const current = answers?.asked === asked ? answers.byHost : NO_ANSWERS
    return new Map([...current].filter(([id, { permit }]) => permits.get(id) === permit))
  }, [answers, asked, permits])
  const found = useMemo(
    () => (active ? listable(chatsWithMatches(byHost, query)) : NO_CHATS),
    [active, byHost, listable, query]
  )
  const searches = [...(active ? permits : [])].map(([hostId, permit]) => {
    const { mayGoOn, more = null } = byHost.get(hostId) ?? {}
    // Nothing listed though there is more must not look like no match, so the next page is taken.
    const skipped = mayGoOn && !found.some((chat) => chat.hostId === hostId) ? more : null
    return { asked, hostId, permit, expanded, skipped }
  })
  const [deadline, setDeadline] = useState<{ asked: Asked; over: boolean } | null>(null)
  const passed = deadline?.asked === asked ? deadline : null
  const done = active && searches.every(({ hostId, skipped }) => byHost.has(hostId) && !skipped)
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
  const hasAnswer = byHost.size > 0
  useEffect(() => {
    if (!searching) {
      return
    }
    const settle = (): void =>
      setDeadline((last) => (last?.asked === asked ? last : { asked, over: false }))
    const timer = setTimeout(settle, hasAnswer ? OTHERS_MS : DEBOUNCE_MS + KEEP_ROWS_MS)
    return () => clearTimeout(timer)
  }, [asked, hasAnswer, searching])
  useEffect(() => {
    if (!searching) {
      return
    }
    const over = (): void => setDeadline({ asked, over: true })
    const timer = setTimeout(over, DEBOUNCE_MS + NOT_ANSWERING_MS)
    return () => clearTimeout(timer)
  }, [asked, searching])

  const [send] = useState(() => createSender(() => setSlow(true), countOutcome))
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
  return {
    state: active ? (settled ? ('settled' as const) : ('waiting' as const)) : ('off' as const),
    chats: settled ? found : NO_CHATS,
    hasMore: settled && byHost.values().some(({ more }) => more),
    searching,
    slow: slow && searching,
    /** Rendered beside the palette; each draws nothing. */
    searches: searches.map((search) => ({
      ...search,
      key: `${search.hostId} ${search.permit} ${openingKey} ${query}`,
      send,
      onAnswer
    }))
  }
}
