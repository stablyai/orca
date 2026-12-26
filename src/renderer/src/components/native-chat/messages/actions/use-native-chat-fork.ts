import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'
import { useHostStructuredAgent } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  agentSessionContextFloorSequence,
  latestAgentSessionContextClearSequence
} from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionLatestTurn } from '../../../../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalSubmission,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  nativeChatForkInventory,
  nativeChatForkRequiresInheritedOriginal,
  nativeChatForkSupport,
  type NativeChatForkSupport
} from '../../../../../../shared/native-chat/transcript/turns/native-chat-fork-offer'
import {
  launchNativeChatFork,
  nativeChatForkSurfaceAddress,
  type NativeChatForkOutcome,
  type NativeChatSideChatRequest
} from '@/components/native-chat/messages/actions/native-chat-fork-launch'
import type { NativeChatStructuredViewProps } from '@/components/native-chat/native-chat-view-types'
import type { NativeChatForkWindowPreset } from './fork-window/native-chat-fork-window-choices'
import { nativeChatForkPoint, nativeChatUserForkPoint } from './native-chat-fork-point'
import { useNativeChatWorktreeForkDialog } from './use-native-chat-worktree-fork-dialog'
import { captureStructuredLaunchSurfaceAddress } from '@/lib/agent-session/launch/structured-agent-session-launch-surface'
import { beginNativeChatSideChatPlacement } from '@/components/native-chat/messages/actions/native-chat-side-chat-placement'
import {
  useNativeChatSideChat,
  type NativeChatSideChat
} from '@/components/native-chat/messages/actions/use-native-chat-side-chat'

/** What an offered row's button needs; the same object while support and pending hold. */
export type NativeChatForkRowAction = {
  /** `none`: the agent can't copy the chat, so Fork opens the window for a recap only. */
  support: NativeChatForkSupport
  /** The row whose fork is opening; every fork action in the chat waits for it. */
  pendingItemId: string | null
  /** Undefined when nothing started: a fork is already opening, or the chat has no workspace. */
  request: (
    throughItemId: string,
    side?: NativeChatSideChatRequest,
    destination?: NativeChatForkDestination,
    draft?: string,
    /** The fork's name; absent, it keeps the name its host gives it. */
    name?: string
  ) => Promise<NativeChatForkOutcome | undefined>
  /** Opens the Fork window with a menu item's starting choices. */
  openWorktreeFork?: (
    throughItemId: string,
    mode?: NativeChatForkWindowPreset,
    draft?: string
  ) => void
  /** The host can fork into a new worktree, so menus offer it as a preset. */
  worktreeForkOffered?: boolean
  /** False where a fork cannot be handed a task to start in the background (terminal chats). */
  subagentOffered?: boolean
  /** The response a fork from one of your messages copies through: the last one before it. */
  forkPointBefore?: (messageItemId: string) => string | undefined
}

/** Another worktree the fork opens in, instead of beside its source. */
export type NativeChatForkDestination = { worktreeId: string }

/** The response a fork into a new worktree copies through, while its dialog is open. */
export type NativeChatWorktreeForkDialog = {
  throughItemId: string
  mode: NativeChatForkWindowPreset
  /** Your message, left unsent in the fork's composer. */
  draft?: string
  close: () => void
}

/** What `/fork` did: opened a fork, waited on one already opening, or found no response to copy. */
export type NativeChatForkLatestOutcome = 'started' | 'pending' | 'none'

export type NativeChatForkSurface = NativeChatForkRowAction & {
  /** Overrides which rows offer Fork, for chats without a session journal (terminal chats). */
  offersRow?: (slot: NativeChatMessageSlot) => boolean
  contextFloorSequence: number
  forkableItemIds: ReadonlySet<string>
  inheritedThroughSequence?: number
  /** Handed to offered rows, so a change in which rows offer it re-renders only those rows. */
  rowAction: NativeChatForkRowAction
}

/** Whether a Fork window opened, or why not: no response to fork yet, or a fork already starting. */
export type NativeChatWorktreeForkOpening = 'opened' | 'nothing' | 'pending'

/** The rows' surface plus `/fork`: the same request, through the newest response still in context. */
export type NativeChatPaneFork = NativeChatForkSurface & {
  forkLatest: () => NativeChatForkLatestOutcome
  /** Opens the Fork window from the newest response still in context. */
  openWorktreeForkLatest?: (mode?: NativeChatForkWindowPreset) => NativeChatWorktreeForkOpening
  worktreeForkDialog: NativeChatWorktreeForkDialog | null
}

/** The chat's "Fork from this response"; recap-only where its agent or host can't copy the chat. */
export function useNativeChatFork(input: {
  sessionId: string
  tabId: string
  agent: AgentType
  target: RuntimeClientTarget
  worktreeId: string | null
  items: readonly AgentJournalRenderItem[]
  submissions?: readonly AgentJournalSubmission[]
  latestTurn?: AgentSessionLatestTurn | null
  epoch: string | null
  contextFloor: AgentJournalCursor | undefined
  /** The chat's options read on its installed agent; the host's own discovery owns it. */
  sessionForkSupport: AgentSessionOptionsResult['forkSupport']
}): NativeChatPaneFork | undefined {
  const host = useStructuredAgentSessionHostCapabilityState(
    input.target,
    AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY
  )
  const inheritedOriginalHost = useStructuredAgentSessionHostCapabilityState(
    input.target,
    AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY,
    true
  )
  const worktreeHost = useStructuredAgentSessionHostCapabilityState(
    input.target,
    AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY
  )
  const registered = useHostStructuredAgent(input.target, input.agent)
  // Kept while its inputs hold, so the rows' action stays the same object.
  const support = useMemo(
    () => nativeChatForkSupport(host, registered, input.sessionForkSupport, inheritedOriginalHost),
    [host, registered, input.sessionForkSupport, inheritedOriginalHost]
  )
  const latest = useRef({ ...input, support })
  useLayoutEffect(() => {
    latest.current = { ...input, support }
  })
  // Reserved at the click, before any await, so a second click never starts a second fork.
  const inFlight = useRef(false)
  // Kept with the chat tab and its conversation: a view released mid-fork returns still waiting on it.
  const [pendingItemId, setPendingItemId, readPending] = useNativeChatViewGuard<string | null>(
    'fork-pending',
    null
  )
  const request = useCallback<NativeChatForkRowAction['request']>(
    (throughItemId, side, destination, draft, name) => {
      const { agent, sessionId, tabId, target, worktreeId } = latest.current
      if (inFlight.current || readPending() !== null || !worktreeId || !isTuiAgent(agent)) {
        return Promise.resolve(undefined)
      }
      inFlight.current = true
      setPendingItemId(throughItemId)
      const placement =
        side && !destination ? beginNativeChatSideChatPlacement(worktreeId, tabId) : undefined
      let outcome: NativeChatForkOutcome = {}
      return launchNativeChatFork({
        agent,
        worktreeId: destination?.worktreeId ?? worktreeId,
        target,
        forkFrom: { sessionId, throughItemId },
        forkRequiresInheritedOriginal:
          latest.current.support.kind === 'known'
            ? nativeChatForkRequiresInheritedOriginal(
                latest.current.items,
                latest.current.support.fork,
                throughItemId,
                {
                  submissions: latest.current.submissions ?? [],
                  latestTurn: latest.current.latestTurn
                }
              )
            : undefined,
        surfaceAddress: destination
          ? captureStructuredLaunchSurfaceAddress(destination.worktreeId)
          : nativeChatForkSurfaceAddress(worktreeId, tabId),
        ...(side ? { side } : {}),
        ...(draft ? { draft } : {}),
        ...(name ? { name } : {})
      })
        .then((launched) => (outcome = launched))
        .finally(() => {
          // A question that never went out leaves its fork in the background.
          placement?.settle(outcome.question === 'failed' ? undefined : outcome.chat)
          inFlight.current = false
          setPendingItemId(null)
        })
    },
    [readPending, setPendingItemId]
  )
  // The floor and inventory read no reply text, so they hold while a reply streams.
  const structure = rowsBesideStreamedText(input.items)
  const clearedThrough = useMemo(
    () => latestAgentSessionContextClearSequence(structure),
    [structure]
  )
  const contextFloorSequence = Math.max(
    clearedThrough,
    agentSessionContextFloorSequence(input.contextFloor, input.epoch)
  )
  // Streaming replaces the items array on every commit; keep the set while its members hold, so the
  // context and every offered row's `fork` stay the same objects.
  const forkableRef = useRef<ReadonlySet<string>>(new Set())
  const inventory = useMemo(() => nativeChatForkInventory(structure), [structure])
  const { inheritedThroughSequence } = inventory
  const forkableItemIds = useMemo(() => {
    const next = inventory.forkableItemIds
    const previous = forkableRef.current
    return next.size === previous.size && [...next].every((id) => previous.has(id))
      ? previous
      : next
  }, [inventory])
  useLayoutEffect(() => {
    forkableRef.current = forkableItemIds
  }, [forkableItemIds])
  const latestForkItemId = useCallback(() => nativeChatForkPoint(latest.current), [])
  const forkPointBefore = useCallback(
    (messageItemId: string): string | undefined =>
      nativeChatUserForkPoint(latest.current, messageItemId),
    []
  )
  const forkLatest = useCallback((): NativeChatForkLatestOutcome => {
    if (inFlight.current || readPending() !== null) {
      return 'pending'
    }
    const throughItemId = latestForkItemId()
    if (!throughItemId) {
      return 'none'
    }
    request(throughItemId)
    return 'started'
  }, [latestForkItemId, readPending, request])
  const worktreeForkOffered = worktreeHost === 'supported'
  const { openWorktreeFork, openWorktreeForkLatest, worktreeForkDialog } =
    useNativeChatWorktreeForkDialog(inFlight, latestForkItemId)
  const rowAction = useMemo<NativeChatForkRowAction>(
    () => ({
      support,
      pendingItemId,
      request,
      forkPointBefore,
      openWorktreeFork,
      worktreeForkOffered
    }),
    [forkPointBefore, openWorktreeFork, pendingItemId, request, support, worktreeForkOffered]
  )
  return useMemo(
    () =>
      !input.worktreeId || !isTuiAgent(input.agent)
        ? undefined
        : {
            ...rowAction,
            contextFloorSequence,
            forkableItemIds,
            inheritedThroughSequence,
            rowAction,
            forkLatest,
            openWorktreeForkLatest,
            worktreeForkDialog
          },
    [
      contextFloorSequence,
      forkableItemIds,
      forkLatest,
      inheritedThroughSequence,
      input.agent,
      input.worktreeId,
      rowAction,
      openWorktreeForkLatest,
      worktreeForkDialog
    ]
  )
}

/** The pane's fork and the `/btw` side chat built on it. */
export type NativeChatPaneForks = {
  fork: NativeChatPaneFork | undefined
  sideChat: NativeChatSideChat | undefined
}

/** A structured pane's fork, shared by its response rows, `/fork` and `/btw`. */
export function useNativeChatPaneFork(
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'tabId' | 'agent' | 'target'>,
  chat: {
    journalItems: readonly AgentJournalRenderItem[]
    submissions?: readonly AgentJournalSubmission[]
    latestTurn?: AgentSessionLatestTurn | null
    epoch: string | null
    contextFloor: AgentJournalCursor | undefined
    forkSupport: AgentSessionOptionsResult['forkSupport']
  },
  worktreeId: string | null
): NativeChatPaneForks {
  const fork = useNativeChatFork({
    sessionId: pane.sessionId,
    tabId: pane.tabId,
    agent: pane.agent,
    target: pane.target,
    worktreeId,
    items: chat.journalItems,
    submissions: chat.submissions,
    latestTurn: chat.latestTurn,
    epoch: chat.epoch,
    contextFloor: chat.contextFloor,
    sessionForkSupport: chat.forkSupport
  })
  const sideChat = useNativeChatSideChat(fork)
  return useMemo(() => ({ fork, sideChat }), [fork, sideChat])
}
