import {
  NativeChatMcpAppChatContext,
  useNativeChatMcpAppChat
} from '../mcp-apps/native-chat-mcp-app-chat'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatWaitingAgentMailRowsContext } from '../queue/NativeChatWaitingAgentMailActions'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import { chatPeopleSeed, slackPeopleOf } from '#shared/connectors/slack-mention-tokens'
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  projectionBesideStreamedText,
  rowsBesideStreamedText
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { NativeChatMessageList } from '../NativeChatMessageList'
import { NativeChatHostClockOffsetContext } from '../conversation/turns/native-chat-host-clock-context'
import { NativeChatSideChatForkPointContext } from '../messages/actions/native-chat-fork-context'
import {
  NativeChatInvocationsContext,
  NativeChatSlackPeopleContext
} from '../native-chat-markdown-mentions'
import { nativeChatInvocations } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import { focusNativeChatPromptCard } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import { NativeChatToolRunWindowProvider } from '../tools/runs/native-chat-tool-run-window-context'
import { NativeChatGalleryCoveredFocusContext } from '../media/images/gallery/native-chat-image-gallery-context'
import type { NativeChatFind } from '../viewport/find/use-native-chat-find'
import {
  closeNativeChatSubagentToPrompt,
  NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE,
  noteNativeChatSubagentParent,
  openNativeChatSubagent,
  openNativeChatSubagentToPrompt,
  takeNativeChatSubagentOpener,
  useNativeChatOpenSubagent,
  type NativeChatSubagentView
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { NativeChatSubagentSheet } from './NativeChatSubagentSheet'
import {
  NativeChatWorkflowAgentTranscript,
  type NativeChatWorkflowAgentSource
} from './NativeChatWorkflowAgentTranscript'
import { workflowAgentIdOfView } from '#shared/native-chat/transcript/subagents/native-chat-workflow-agent-view'
import { NativeChatInSubagentSheet } from './native-chat-subagent-sheet-context'
import { NativeChatSubagentSheetHost } from './NativeChatSubagentSheetLayer'

/** Where focus goes once the sheet closes: what opened it, else its roster entry or strip row, else the composer. */
function returnFocusTarget(
  main: HTMLElement,
  agentId: string,
  opener: Element | 'prompt' | undefined
): HTMLElement | null {
  if (opener instanceof HTMLElement && opener.isConnected && opener.closest('[inert]') === null) {
    return opener
  }
  const id = CSS.escape(agentId)
  const root = main.closest('[data-native-chat-root]')
  return (
    main.querySelector<HTMLElement>(`[data-native-chat-subagent-entry="${id}"] button`) ??
    root?.querySelector<HTMLElement>(`[data-native-chat-agent-row="${id}"]`) ??
    root?.querySelector<HTMLElement>('[data-native-chat-prompt-editor]') ??
    null
  )
}

/** `current` while shown; covered, what it drew on covering until `beside` (its rows besides streamed
 *  text) changes, then `current`, which never shows less text than was drawn. */
function useHeldWhileHidden<T extends readonly object[]>(
  current: T | undefined,
  hidden: boolean,
  beside: (rows: T) => T
): T | undefined {
  const [held, setHeld] = useState<{ base: T; drawn: T } | null>(null)
  if (!hidden || current === undefined) {
    if (held !== null) {
      setHeld(null)
    }
    return current
  }
  const base = beside(current)
  if (held?.base !== base) {
    setHeld({ base, drawn: current })
    return current
  }
  return held.drawn
}

/** Hands dropped focus back to the opener, subagent row, or composer when the detail view closes. */
function useRestoreSubagentCloseFocus(
  mainRef: React.RefObject<HTMLDivElement | null>,
  paneKey: string,
  openId: string | null
): void {
  const previousSheetRef = useRef<{ paneKey: string; openId: string | null }>({
    paneKey,
    openId: null
  })
  useEffect(() => {
    const previous = previousSheetRef.current
    previousSheetRef.current = { paneKey, openId }
    if (previous.paneKey !== paneKey || previous.openId === null || openId !== null) {
      return undefined
    }
    const previousId = previous.openId
    const opener = takeNativeChatSubagentOpener(paneKey)
    // The conversation leaves inert a commit later; only focus the closing surface dropped is handed back.
    const frame = requestAnimationFrame(() => {
      const main = mainRef.current
      const active = document.activeElement
      // Focus on the pane root, which owns no control, counts as dropped too.
      if (
        !main ||
        (active !== null && active !== document.body && !active.matches('[data-native-chat-root]'))
      ) {
        return
      }
      const root = main.closest('[data-native-chat-root]')
      if (opener === 'prompt' && root && focusNativeChatPromptCard(root, null)) {
        return
      }
      returnFocusTarget(main, previousId, opener)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [mainRef, openId, paneKey])
}

/** The conversation stays mounted and in place under an open subagent's sheet, so closing keeps the reader's place. */
export function NativeChatSubagentTranscripts({
  paneKey,
  find,
  transport,
  workflowAgents,
  hostClockOffsetMs = 0,
  askers,
  ...props
}: React.ComponentProps<typeof NativeChatMessageList> & {
  /** The chat's status pane key, which also names it to the sidebar's subagent rows. */
  paneKey: string
  find: Pick<NativeChatFind, 'isOpen' | 'query'>
  /** The chat's own composer transport, through which its MCP Apps send messages. */
  transport?: NativeChatStructuredComposerTransport
  /** Absent where the chat's host runs no workflows of its own (a terminal chat). */
  workflowAgents?: NativeChatWorkflowAgentSource
  /** Client minus host clock, for the rows' running times; a workflow agent's bring their own. */
  hostClockOffsetMs?: number
  askers?: AgentSessionHistoryPage['askers']
}): React.JSX.Element {
  const mcpAppChat = useNativeChatMcpAppChat(
    transport,
    props.session.agent,
    props.journalHostWork,
    props.session.sessionId ?? null
  )
  const sessionCommands = transport?.sessionCommands
  const invocations = useMemo(
    () => nativeChatInvocations(props.session.agent, sessionCommands),
    [props.session.agent, sessionCommands]
  )
  const host = useContext(NativeChatSubagentSheetHost)
  const stop = host?.stop
  const presentation = host?.presentation ?? 'sheet'
  const canShowBeside = host?.canShowBeside ?? false
  const setPresentation = host?.setPresentation
  // A terminal chat's waiting prompt is always its main agent's.
  const waiting =
    host?.waiting !== undefined ? host.waiting : props.awaitingInput ? null : undefined
  const openId = useNativeChatOpenSubagent(paneKey)?.agentId ?? null
  const workflowAgentId = workflowAgentIdOfView(openId)
  const open = useCallback(
    (agentId: string | null) => openNativeChatSubagent(paneKey, agentId),
    [paneKey]
  )
  const togglePresentation = useCallback(() => {
    setPresentation?.(presentation === 'beside' ? 'sheet' : 'beside')
  }, [presentation, setPresentation])
  const main = useMemo<NativeChatSubagentView>(() => ({ agentId: null, open }), [open])
  const titleId = useId()
  const showWaiting = useCallback(
    (agentId: string | null) =>
      agentId === null
        ? closeNativeChatSubagentToPrompt(paneKey)
        : openNativeChatSubagentToPrompt(paneKey, agentId),
    [paneKey]
  )
  const isVisible = props.isVisible ?? true
  const [sheet, setSheet] = useState({ paneKey, openId, isVisible, opened: false })
  let { opened } = sheet
  if (sheet.paneKey !== paneKey || sheet.openId !== openId || sheet.isVisible !== isVisible) {
    opened = isVisible && sheet.isVisible && sheet.paneKey === paneKey && openId !== null
    setSheet({ paneKey, openId, isVisible, opened })
  }
  const shown = useMemo<NativeChatSubagentView | null>(
    () =>
      openId === null
        ? null
        : {
            agentId: openId,
            open,
            opened,
            noteParent: (parentId) => noteNativeChatSubagentParent(paneKey, openId, parentId),
            sheet: {
              titleId,
              stop,
              waiting,
              showWaiting,
              presentation,
              canShowBeside,
              onTogglePresentation: setPresentation ? togglePresentation : undefined
            }
          },
    [
      canShowBeside,
      open,
      opened,
      openId,
      paneKey,
      presentation,
      setPresentation,
      showWaiting,
      stop,
      titleId,
      togglePresentation,
      waiting
    ]
  )
  // Paused under a covering sheet, the conversation keeps the rows and messages it last drew until
  // they change besides streamed text; when shown beside chat, both transcripts stay live.
  const mainCovered = shown !== null && presentation === 'sheet'
  const mainItems = useHeldWhileHidden(props.journalItems, mainCovered, rowsBesideStreamedText)
  const mainMessages = useHeldWhileHidden(
    props.session.messages,
    mainCovered,
    projectionBesideStreamedText
  )!
  const mainSession = useMemo(
    () =>
      mainMessages === props.session.messages
        ? props.session
        : { ...props.session, messages: mainMessages },
    [mainMessages, props.session]
  )
  const seed = useMemo(() => chatPeopleSeed(askers), [askers])
  const slackPeople = useMemo(() => slackPeopleOf(mainMessages, seed), [mainMessages, seed])
  const mainRef = useRef<HTMLDivElement>(null)
  const sheetView = useCallback(
    () =>
      presentation === 'sheet'
        ? (mainRef.current
            ?.closest('[data-native-chat-root]')
            ?.querySelector<HTMLElement>(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`) ?? null)
        : null,
    [presentation]
  )
  useRestoreSubagentCloseFocus(mainRef, paneKey, openId)
  const transcripts = (
    <NativeChatToolRunWindowProvider isVisible={isVisible} find={find}>
      <div ref={mainRef} className="relative flex min-h-0 flex-1 flex-col">
        {/* Paused under the sheet, as when hidden: its scroll stays where the reader left it. */}
        <NativeChatSlackPeopleContext value={slackPeople}>
          {/* A sheet opened over an open image viewer takes the focus the viewer gives up. */}
          <NativeChatGalleryCoveredFocusContext value={sheetView}>
            <NativeChatHostClockOffsetContext value={hostClockOffsetMs}>
              <NativeChatMessageList
                {...props}
                session={mainSession}
                journalItems={mainItems}
                isVisible={isVisible && !mainCovered}
                subagentView={main}
              />
            </NativeChatHostClockOffsetContext>
          </NativeChatGalleryCoveredFocusContext>
        </NativeChatSlackPeopleContext>
      </div>
      {shown && openId !== null ? (
        <NativeChatSubagentSheet paneKey={paneKey} agentId={openId} titleId={titleId}>
          {/* `/btw` forks from the conversation, never from a subagent's rows. */}
          <NativeChatSideChatForkPointContext value={undefined}>
            <NativeChatInSubagentSheet value>
              {/* The conversation's waiting mail draws in the conversation, not in a subagent's rows. */}
              <NativeChatWaitingAgentMailRowsContext value={null}>
                {workflowAgentId !== null && workflowAgents ? (
                  <NativeChatWorkflowAgentTranscript
                    key={openId}
                    agentId={workflowAgentId}
                    paneKey={paneKey}
                    source={workflowAgents}
                    view={shown}
                    session={props.session}
                    isVisible={isVisible}
                    expandSignal={props.expandSignal}
                    structuredAttachments={props.structuredAttachments}
                    runtimeContext={props.runtimeContext}
                    executionHostId={props.executionHostId}
                  />
                ) : (
                  <NativeChatHostClockOffsetContext key={openId} value={hostClockOffsetMs}>
                    <NativeChatMessageList
                      session={props.session}
                      journalItems={props.journalItems}
                      journalSubmissions={props.journalSubmissions}
                      journalLatestTurn={props.journalLatestTurn}
                      subagentRoster={props.subagentRoster}
                      subagentView={shown}
                      isVisible={isVisible}
                      isWorking={false}
                      expandSignal={props.expandSignal}
                      structuredAttachments={props.structuredAttachments}
                      runtimeContext={props.runtimeContext}
                      executionHostId={props.executionHostId}
                    />
                  </NativeChatHostClockOffsetContext>
                )}
              </NativeChatWaitingAgentMailRowsContext>
            </NativeChatInSubagentSheet>
          </NativeChatSideChatForkPointContext>
        </NativeChatSubagentSheet>
      ) : null}
    </NativeChatToolRunWindowProvider>
  )
  return (
    <NativeChatInvocationsContext value={invocations}>
      <NativeChatMcpAppChatContext value={mcpAppChat}>{transcripts}</NativeChatMcpAppChatContext>
    </NativeChatInvocationsContext>
  )
}
