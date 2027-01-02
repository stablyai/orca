import { useCallback, useEffect, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { sessionTabPaneKey } from '#shared/remote-runtime/session-graph/session-tab-pane-key'
import { rowNeedsYou, type AgentListRow } from '../../agents/agent-list-rows'
import {
  flushNeedsYouAnswers,
  holdNeedsYouAnswer,
  useNeedsYouAnswersOwner,
  useNeedsYouUnanswered,
  type NeedsYouAnswer
} from '../../bots/items/needs-you-held-answers'
import { CountBadge } from '../../components/feedback/CountBadge'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { NavBarButton, NavBarButtonGroup } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { NavRailSlot, useNavRailRoomOverKeyboard } from '../../layout/nav-rail'
import { useSideRailStrip } from '../../layout/side-rail'
import { useOpenHomeTab } from '../../navigation/home-tab-request'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useRouteShown } from '../../navigation/route-shown'
import { workspaceExecutionHostsMatch } from '../../navigation/route-param-reader'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useNativeLauncher } from '../../new-workspace/use-native-launcher'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useMobileComposerFocused } from '../native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { mobileNativeChatScopeKey } from '../native-chat/conversation/mobile-native-chat-scope-key'
import { holdSessionLeave } from '../session-leave-guard'
import { useOpenOtherWorkspace } from '../tabs/use-open-other-workspace'
import { SessionThreadsPanel } from './SessionThreadsPanel'
import { SessionWaitingCard } from './SessionWaitingCard'
import { ThreadsIcon } from './ThreadsIcon'
import { useNewlyWaiting, waitKey } from './use-newly-waiting'
import { useSessionThreads } from './use-session-threads'

const NONE: readonly AgentListRow[] = []

export type SessionThreadsController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'tabState'
  | 'selection'
  | 'markdownActions'
  | 'dictationControls'
  | 'feedback'
  | 'hostDetails'
>

/** This computer's other threads from inside a session with a side strip: its lowest button, the panel it
 *  raises, and the card of one that just began to wait. */
export function SessionThreads({
  controller,
  covered
}: {
  controller: SessionThreadsController
  /** The tabs sidebar lies over the chat. */
  covered: boolean
}) {
  const t = useMobileTranslation()
  const { hostId, worktreeId } = controller.route
  const { showToast } = controller.feedback
  const { requestLeaveSession } = controller.markdownActions
  const openPaneKey = sessionTabPaneKey(controller.selection.activeSessionTab)
  const strip = useSideRailStrip()
  const overKeyboard = useNavRailRoomOverKeyboard() !== null
  const shown = useRouteShown()
  const { client, state } = useHostClient(hostId)
  // The gates in reach are those of the computer the session runs on, so a card across two of them only opens.
  const executionHost = useWorkspaceExecutionHost()
  const { threads, servers, readAt, failed } = useSessionThreads(hostId)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HostInstance>(null)
  const router = useRouteHandoff()
  const openLauncher = useNativeLauncher(router)
  const openHomeTab = useOpenHomeTab()
  const openWorkspace = useOpenOtherWorkspace(hostId, (leave) =>
    requestLeaveSession(undefined, leave)
  )
  const openThread = ({ entry }: AgentListRow) => {
    if (!holdSessionLeave()) {
      // Before its own card can be answered another way.
      void flushNeedsYouAnswers()
      openWorkspace({
        worktreeId: entry.worktreeId,
        name: entry.workspaceName,
        paneKey: entry.agent.paneKey,
        executionHost: entry.executionHost?.id
      })
    }
  }
  const isOpen = ({ entry }: AgentListRow): boolean =>
    entry.agent.paneKey === openPaneKey &&
    workspaceExecutionHostsMatch(entry.executionHost?.id, executionHost)
  const needYou = threads.filter((row) => rowNeedsYou(row) && !isOpen(row))
  const composing = useMobileComposerFocused(
    mobileNativeChatScopeKey(hostId, worktreeId, controller.tabState.activeSessionTabId)
  )
  const { isStarting, isRecording, isProcessing } = controller.dictationControls.dictation
  const ownAsk = threads.some((row) => rowNeedsYou(row) && isOpen(row))
  const { asking, dismiss, keep } = useNewlyWaiting({
    threads,
    servers,
    readAt,
    isOpen,
    // Its own request stands where the card would.
    quiet:
      composing ||
      overKeyboard ||
      isStarting ||
      isRecording ||
      isProcessing ||
      open ||
      covered ||
      ownAsk
  })
  useNeedsYouAnswersOwner(shown, showToast)
  const [card] = useNeedsYouUnanswered(useOne(asking), waitKey)
  const lastCard = useLeaving(card)
  // Undo is in the chat's own toast, clear of the message box the card stood on; it brings the card back.
  const answer =
    (key: string): NeedsYouAnswer =>
    (says, send) => {
      keep(key)
      const { undo } = holdNeedsYouAnswer(key, says, send)
      showToast({
        message: says,
        action: {
          label: t('bots.access.undo', 'Undo'),
          onPress: () => {
            if (!undo()) {
              showToast(t('bots.needs.alreadySent', 'It was already sent.'))
            }
          }
        }
      })
    }
  const label = t('home.tabs.sessions', 'Threads')
  const count = needYou.length
  const needYouLabel =
    count === 1
      ? t('session.tabBar.needYou_one', '{{count}} needs you', { count })
      : t('session.tabBar.needYou_other', '{{count}} need you', { count })
  if (!strip) {
    return null
  }
  return (
    <>
      {/* Over the keyboard the message being typed has the strip. */}
      {overKeyboard ? null : (
        <NavRailSlot slot="main">
          <NavBarButtonGroup rail>
            <NavBarButton
              ref={buttonRef}
              icon={ThreadsIcon}
              badge={<CountBadge count={count} />}
              accessibilityLabel={count > 0 ? `${label}, ${needYouLabel}` : label}
              onPress={() => setOpen(true)}
            />
          </NavBarButtonGroup>
          {lastCard ? (
            <SessionWaitingCard
              key={waitKey(lastCard)}
              row={lastCard}
              visible={card !== undefined}
              answer={answer(waitKey(lastCard))}
              client={executionHost || lastCard.entry.executionHost ? null : client}
              strip={strip}
              onNotNow={dismiss}
              onOpen={() => {
                dismiss()
                openThread(lastCard)
              }}
            />
          ) : null}
        </NavRailSlot>
      )}
      <SessionThreadsPanel
        visible={open}
        strip={strip}
        buttonRef={buttonRef}
        threads={threads}
        emptyLine={
          state !== 'connected'
            ? t('bots.items.write.offline', '{{host}} is offline.', {
                host: controller.hostDetails.hostName
              })
            : readAt !== null
              ? t('homeSessions.emptyTitle', 'No threads yet')
              : failed
                ? t('common.loadError.generic', 'Something went wrong. Try again.')
                : null
        }
        isOpen={isOpen}
        onOpen={(row) => {
          setOpen(false)
          if (!isOpen(row)) {
            openThread(row)
          }
        }}
        onAll={() => {
          setOpen(false)
          requestLeaveSession(undefined, () => openHomeTab('agents'))
        }}
        onNew={() => {
          setOpen(false)
          if (!openLauncher(hostId)) {
            router.push(`/h/${encodeURIComponent(hostId)}/new-workspace`)
          }
        }}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

/** One entry as a list that stays the same while it does. */
function useOne(row: AgentListRow | null): readonly AgentListRow[] {
  const [list, setList] = useState<readonly AgentListRow[]>(row ? [row] : NONE)
  if ((list[0] ?? null) !== row) {
    setList(row ? [row] : NONE)
  }
  return list
}

/** The card shown, and for the length of its exit the one that was. */
function useLeaving(card: AgentListRow | undefined): AgentListRow | undefined {
  const [last, setLast] = useState(card)
  if (card !== undefined && card !== last) {
    setLast(card)
  }
  const drop = useCallback(() => setLast(undefined), [])
  useEffect(() => {
    if (card !== undefined) {
      return
    }
    const timer = setTimeout(drop, MOTION_ROLES.menuClose.opacityMs)
    return () => clearTimeout(timer)
  }, [card, drop])
  return card ?? last
}
