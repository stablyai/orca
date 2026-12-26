import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  openModAsks,
  type ModAsks
} from '../../../../../shared/agent-session/mod-panes/answer-mod-ask'
import { answerNativeChatModAsk } from './native-chat-mod-ask'
import { AGENT_SESSION_MOD_PANES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  type AgentSessionModPaneEvent,
  type AgentSessionModPaneOperation,
  type AgentSessionModPaneResult,
  type AgentSessionModPaneRoster,
  type AgentSessionModPlacedRow,
  type AgentSessionModStatusLine
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { openNativeChatModPaneStream } from './native-chat-mod-pane-stream'
import { ModSiteStore } from './mod-site-store'
import { showNativeChatModToast } from './native-chat-mod-toast'

const NO_STATUS: AgentSessionModStatusLine[] = []
const NO_PLACED: AgentSessionModPlacedRow[] = []

export type NativeChatModPanes = {
  sites: ModSiteStore
  status: readonly AgentSessionModStatusLine[]
  /** The rows mods placed in the conversation. */
  placed: readonly AgentSessionModPlacedRow[]
  roster: AgentSessionModPaneRoster
  /** Moves each time the agent asks to draw that pane again. */
  revisionOf: (paneId: string) => number
  act: (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>
  /** The person hid the panel; a pane that opens or asks for the keyboard shows it again. */
  hidden: boolean
  setHidden: (hidden: boolean) => void
  /** A pane asked for the keyboard and the panel has yet to answer it. */
  focusRequest: string | null
  /** The chat is on screen in the focused group, where a pane may take the keyboard. */
  active: boolean
}

/** The chat agent's mod panes (Claude Code's `$.ui.open`), read while the chat is on screen; a
 *  null target or session reads none. */
export function useNativeChatModPanes({
  target,
  sessionId,
  isVisible,
  isFocusedGroup,
  composerRef
}: {
  target: RuntimeClientTarget | null
  sessionId: string | null
  isVisible: boolean
  isFocusedGroup: boolean
  composerRef: RefObject<NativeChatComposerHandle | null>
}): NativeChatModPanes {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const host = useMemo<RuntimeClientTarget>(
    () => (environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }),
    [environmentId]
  )
  // The local runtime is this build; a paired host must say it answers the pane requests.
  const remoteDraws =
    useStructuredAgentSessionHostCapabilityState(
      environmentId === null ? null : host,
      AGENT_SESSION_MOD_PANES_RUNTIME_CAPABILITY
    ) === 'supported'
  // What was read belongs to one chat on one host; another, or an agent that opens no panes, has none.
  const scope =
    target === null || sessionId === null ? null : `${environmentId ?? 'local'}:${sessionId}`
  const reads = scope !== null && isVisible && (environmentId === null || remoteDraws)
  const [read, setRead] = useState<{ scope: string; roster: AgentSessionModPaneRoster } | null>(
    null
  )
  const roster =
    read !== null && read.scope === scope ? read.roster : EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
  const [statusRead, setStatusRead] = useState<{
    scope: string
    lines: AgentSessionModStatusLine[]
  } | null>(null)
  const status = statusRead !== null && statusRead.scope === scope ? statusRead.lines : NO_STATUS
  const [placedRead, setPlacedRead] = useState<{
    scope: string
    rows: AgentSessionModPlacedRow[]
  } | null>(null)
  const placed = placedRead !== null && placedRead.scope === scope ? placedRead.rows : NO_PLACED
  const active = isVisible && isFocusedGroup
  const [reader] = useState(() => createNonSecureContextUuid())
  const act = useCallback(
    (operation: AgentSessionModPaneOperation): Promise<AgentSessionModPaneResult> =>
      sessionId === null
        ? Promise.resolve({ status: 'not-running' })
        : callStructuredAgentSession<AgentSessionModPaneResult>(host, 'agentSession.modPane', {
            sessionId,
            operation: operation.action === 'press' ? { ...operation, reader } : operation
          }).catch((error: unknown): AgentSessionModPaneResult => ({
            status: 'failed',
            message: error instanceof Error ? error.message : null
          })),
    [host, reader, sessionId]
  )
  const sites = useMemo(() => new ModSiteStore(act), [act])
  const [revisions, setRevisions] = useState<{ all: number; byPane: Record<string, number> }>({
    all: 0,
    byPane: {}
  })
  const [hidden, setHidden] = useState(false)
  const seen = useRef<{ scope: string | null; paneIds: ReadonlySet<string> }>({
    scope: null,
    paneIds: new Set()
  })

  const shown = useRef(scope)
  useLayoutEffect(() => {
    shown.current = scope
  }, [scope])
  const onAsk = useLatestHandler(
    (
      event: Extract<AgentSessionModPaneEvent, { type: 'ask' }>,
      asks: ModAsks,
      askedIn: string
    ): void => {
      // The window that pressed answers; with no press, the one the person is in.
      if (event.reader === null ? !active : event.reader !== reader) {
        return
      }
      const pressed = event.reader !== null
      void asks.answer(
        event.askId,
        () =>
          // Another chat may have taken this one's place, and its composer.
          shown.current === askedIn
            ? answerNativeChatModAsk(event.ask, composerRef.current, pressed)
            : Promise.resolve({ done: false }),
        // With a question in the composer's place, a phone may still have a draft.
        pressed ? undefined : { able: () => (composerRef.current?.readDraft?.() ?? null) !== null }
      )
    }
  )

  useEffect(() => {
    if (scope === null) {
      // The chat went to another agent, perhaps before its stream said the mods ended.
      sites.setLive(false)
    }
    if (!reads || scope === null || sessionId === null) {
      return
    }
    const asks = openModAsks(act)
    // The first roster of each stream redraws the panes already held: the host replays no redraws.
    const onOpened = (): void => {
      setRevisions((current) => ({ ...current, all: current.all + 1 }))
      sites.invalidate(null)
    }
    const onEvent = (event: AgentSessionModPaneEvent): void => {
      if (event.type === 'chrome') {
        sites.setLive(event.live)
        setStatusRead({ scope, lines: event.status })
        return
      }
      if (event.type === 'toast') {
        showNativeChatModToast(sessionId, event)
        return
      }
      if (event.type === 'ask') {
        onAsk(event, asks, scope)
        return
      }
      if (event.type === 'ask-ended') {
        asks.ended(event.askId)
        return
      }
      if (event.type === 'invalidate') {
        sites.invalidate(event.sites ?? null)
        const paneIds = event.paneIds
        setRevisions((current) =>
          paneIds === null
            ? { ...current, all: current.all + 1 }
            : {
                ...current,
                byPane: Object.fromEntries([
                  ...Object.entries(current.byPane),
                  ...paneIds.map((id) => [id, (current.byPane[id] ?? 0) + 1] as const)
                ])
              }
        )
        return
      }
      if (event.type === 'placed') {
        setPlacedRead({ scope, rows: event.rows })
        return
      }
      const next = event.roster
      const known = seen.current.scope === scope ? seen.current.paneIds : new Set<string>()
      seen.current = { scope, paneIds: new Set(next.panes.map((pane) => pane.id)) }
      if (next.panes.some((pane) => !known.has(pane.id)) || next.focusRequestedId !== null) {
        setHidden(false)
      }
      setRead({ scope, roster: next })
    }
    const stop = openNativeChatModPaneStream(host, { sessionId, reader }, { onEvent, onOpened })
    return () => {
      asks.close()
      stop()
    }
  }, [act, host, onAsk, reader, reads, scope, sessionId, sites])
  const revisionOf = useCallback(
    (paneId: string) => revisions.all + (revisions.byPane[paneId] ?? 0),
    [revisions]
  )
  const focusRequest = roster.focusRequestedId
  return useMemo(
    () => ({
      roster,
      revisionOf,
      act,
      hidden,
      setHidden,
      focusRequest,
      active,
      sites,
      status,
      placed
    }),
    [act, active, focusRequest, hidden, placed, revisionOf, roster, sites, status]
  )
}
