import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  type AgentSessionModPaneEvent,
  type AgentSessionModPaneOperation,
  type AgentSessionModPaneResult,
  type AgentSessionModPaneRoster,
  type AgentSessionModPlacedRow
} from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import { openModAsks } from '../../../../../src/shared/agent-session/mod-panes/answer-mod-ask'
import { useWindowDimensions } from 'react-native'
import { useAppActive } from '../../../hooks/use-now'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import { layout } from '../../../theme/mobile-theme'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import { readMobileNativeChatDraftText } from '../composer/drafts/mobile-native-chat-draft-store'
import type { MobileNativeChatController } from '../mobile-native-chat-controller-contract'
import { answerMobileModAsk, type MobileModDraft } from './mobile-mod-ask'
import {
  MobileModColumnsContext,
  MobileModPanesContext,
  MobileModPlacedContext,
  MobileModSitesContext
} from './mobile-mod-contexts'
import { MobileModSiteDrawing } from './MobileModSiteDrawing'
import { MobileModSiteStore, type MobileModAct } from './mobile-mod-site-store'
import { openMobileModStream } from './mobile-mod-stream'
import { modColumns } from './mobile-mod-tree-style'

const MIN_TOAST_MS = 1_000
// With no press to say where the person is, a desktop chat in use answers first.
const YIELD_MS = 500
const MAX_TOAST_MS = 60_000

type ChatMods = {
  placed: readonly AgentSessionModPlacedRow[]
  roster: AgentSessionModPaneRoster
  revisions: { all: number; byPane: Readonly<Record<string, number>> }
}

const NO_MODS: ChatMods = {
  placed: [],
  roster: EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  revisions: { all: 0, byPane: {} }
}

function phoneOperation(
  operation: AgentSessionModPaneOperation,
  reader: string
): AgentSessionModPaneOperation {
  switch (operation.action) {
    case 'press':
      return { surface: 'mobile', ...operation, reader }
    case 'render':
    case 'render-site':
    case 'input':
    case 'select':
      return { surface: 'mobile', ...operation }
    case 'answer':
    case 'claim':
    case 'client-message':
    case 'client-module':
    case 'client-press':
    case 'close':
    case 'focus':
    case 'show':
      return operation
  }
}

function bumped(
  { all, byPane }: ChatMods['revisions'],
  paneIds: readonly string[] | null
): ChatMods['revisions'] {
  return paneIds === null
    ? { all: all + 1, byPane }
    : {
        all,
        byPane: {
          ...byPane,
          ...Object.fromEntries(paneIds.map((id) => [id, (byPane[id] ?? 0) + 1]))
        }
      }
}

/** What Claude Code mods draw in this chat, read while it is on screen. No source (a terminal
 *  chat, or a host that offers phones no mods) sends nothing. */
export function MobileModsProvider({
  chat,
  onToast,
  children
}: {
  chat: Pick<
    MobileNativeChatController,
    'nativeChatModSource' | 'chatDraftKey' | 'setChatComposerText'
  >
  onToast?: (message: string, durationMs?: number) => void
  children: ReactNode
}): React.JSX.Element {
  const source = chat.nativeChatModSource ?? null
  const { chatDraftKey: draftKey, setChatComposerText: write } = chat
  const draft = useMemo<MobileModDraft | null>(
    () => (draftKey ? { read: () => readMobileNativeChatDraftText(draftKey), write } : null),
    [draftKey, write]
  )
  const clipboard = useClipboardWriter()
  const [reader] = useState(randomV4Uuid)
  const [read, setRead] = useState<{ source: typeof source; mods: ChatMods }>({
    source,
    mods: NO_MODS
  })
  const mods = read.source === source ? read.mods : NO_MODS
  const act = useMemo<MobileModAct | null>(
    () =>
      source &&
      ((operation) =>
        callAgentSession<AgentSessionModPaneResult>(
          source.client,
          'agentSession.modPane',
          { sessionId: source.sessionId, operation: phoneOperation(operation, reader) },
          undefined,
          { failWhenDisconnected: true }
        ).catch((error: unknown) => ({
          status: 'failed',
          message: error instanceof Error ? error.message : null
        }))),
    [source, reader]
  )
  const sites = useMemo(
    () => act && { store: new MobileModSiteStore(act), Drawing: MobileModSiteDrawing },
    [act]
  )
  const latest = useRef({ source, draft, draftKey, onToast, copy: clipboard.writeText })
  useLayoutEffect(() => {
    latest.current = { source, draft, draftKey, onToast, copy: clipboard.writeText }
  })
  useEffect(() => {
    if (!source || !sites) {
      return undefined
    }
    const asks = openModAsks(sites.store.act)
    const update = (change: (mods: ChatMods) => ChatMods): void =>
      setRead((current) => ({
        source,
        mods: change(current.source === source ? current.mods : NO_MODS)
      }))
    const redraw = (paneIds: readonly string[] | null): void =>
      update((current) => ({ ...current, revisions: bumped(current.revisions, paneIds) }))
    const onEvent = (event: AgentSessionModPaneEvent): void => {
      switch (event.type) {
        case 'chrome':
          sites.store.setLive(event.live)
          return
        case 'invalidate':
          sites.store.invalidate(event.sites ?? null)
          redraw(event.paneIds)
          return
        case 'placed':
          update((current) => ({ ...current, placed: event.rows }))
          return
        case 'roster':
          update((current) => ({ ...current, roster: event.roster }))
          return
        case 'toast': {
          const { plugin, text, timeoutMs } = event
          latest.current.onToast?.(
            // Whose words these are: a mod's toast must not read as Orca's own.
            `${plugin}: ${text}`,
            timeoutMs === null
              ? undefined
              : Math.min(MAX_TOAST_MS, Math.max(MIN_TOAST_MS, timeoutMs))
          )
          return
        }
        case 'ask':
          // Until this stream stops, another chat may already be the one on screen.
          if (
            latest.current.source === source &&
            (event.reader === null || event.reader === reader)
          ) {
            const pressed = event.reader !== null
            const asked = latest.current.draftKey
            // Another chat's draft may stand in its place by now.
            const stands = (): boolean =>
              latest.current.source === source && latest.current.draftKey === asked
            void asks.answer(
              event.askId,
              () =>
                stands()
                  ? answerMobileModAsk(
                      event.ask,
                      latest.current.draft,
                      latest.current.copy,
                      pressed
                    )
                  : Promise.resolve({ done: false }),
              pressed
                ? undefined
                : { waitMs: YIELD_MS, able: () => stands() && latest.current.draft !== null }
            )
          }
          return
        case 'ask-ended':
          asks.ended(event.askId)
      }
    }
    const stop = openMobileModStream(
      source.client,
      { sessionId: source.sessionId, reader },
      {
        onEvent,
        onOpened: () => {
          redraw(null)
          sites.store.invalidate(null)
        }
      }
    )
    return () => {
      asks.close()
      stop()
    }
  }, [source, sites, reader])
  const appActive = useAppActive()
  const wasActive = useRef(appActive)
  // iOS stops a picture's motion in the background and leaves it stopped; a new drawing moves again.
  useEffect(() => {
    if (appActive && !wasActive.current) {
      setRead((current) => ({
        ...current,
        mods: { ...current.mods, revisions: bumped(current.mods.revisions, null) }
      }))
      sites?.store.invalidate(null)
    }
    wasActive.current = appActive
  }, [appActive, sites])
  const { roster, revisions, placed } = mods
  const panes = useMemo(
    () =>
      roster.panes.length === 0
        ? null
        : { roster, revisionOf: (id: string) => revisions.all + (revisions.byPane[id] ?? 0) },
    [roster, revisions]
  )
  const columns = modColumns(useWindowDimensions().width - 2 * layout.screenInset)
  return (
    <MobileModSitesContext value={sites}>
      <MobileModPanesContext value={panes}>
        <MobileModColumnsContext value={columns}>
          <MobileModPlacedContext value={placed}>{children}</MobileModPlacedContext>
        </MobileModColumnsContext>
      </MobileModPanesContext>
    </MobileModSitesContext>
  )
}
