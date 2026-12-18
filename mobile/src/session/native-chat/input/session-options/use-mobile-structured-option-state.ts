import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { mobileStructuredSessionStatusFeed } from '../../agent-session/mobile-structured-session-status-feed'
import { projectRuntimePermission } from '../../../../../../src/shared/agent-session/options/permissions/structured-agent-session-permission-option'
import { useMobileStructuredSelectionController } from './use-mobile-structured-selection-controller'
import type { AgentSessionRewindSupport } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import {
  clearInFlightSessionOptions,
  readInFlightSessionOptions,
  useRereadOnOptionStampChange
} from './mobile-session-options-read-cache'
import { forgetMobileCreatedStructuredSession } from '../../agent-session/mobile-created-structured-sessions'
import { createStructuredAgentSessionOptionsReadOwner } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-options-read-owner'
import { BoundedMap } from '../../../../../../src/shared/collections/bounded-map'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { AgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { usesInstalledAgentModelCatalog } from '../../../../../../src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { structuredAgentSessionFirstFrameOptionState } from '../../../../../../src/shared/agent-session/options/view/structured-agent-session-first-frame'
import type { HostModelCatalogCache } from './use-mobile-host-model-catalog-upgrade'
import { structuredAgentSessionReportsAtFence } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-runtime-reports'

// Matches the transcripts this view retains per chat.
const MAX_RETAINED_CHAT_READERS = 32
const UNSUPPORTED_REWIND: AgentSessionRewindSupport = { supported: false, reason: 'unsupported' }

export function useMobileStructuredOptionState(args: {
  modelCatalogCache?: HostModelCatalogCache | null
  client: RpcClient | null
  optionStamp?: string
  sendSelection?: boolean
  newLaunch: boolean
  worktree?: string
  coherentCatalog?: boolean
  agent: string | null
  enabled: boolean
  statusFeed: boolean
  fence: number | null
  optionCatalog: AgentSessionOptionCatalog | null
  sessionId: string | null
  turnId: string | null
  unloadedTurnRevisions: number | undefined
}) {
  const {
    agent,
    enabled,
    statusFeed,
    fence,
    optionCatalog,
    sessionId,
    turnId,
    unloadedTurnRevisions,
    modelCatalogCache,
    client,
    optionStamp,
    sendSelection,
    newLaunch,
    worktree,
    coherentCatalog: hostCoherentCatalog = false
  } = args
  const connected = useSyncExternalStore(
    client?.onStateChange ?? (() => () => {}),
    () => client?.getState() === 'connected'
  )
  const feed =
    enabled && connected && statusFeed && client && sessionId
      ? mobileStructuredSessionStatusFeed(client)
      : null
  const summary = useSyncExternalStore(feed?.subscribe ?? (() => () => {}), () =>
    sessionId ? feed?.getSnapshot().get(sessionId) : undefined
  )
  const providerStarting = summary?.hostExecutionPhase === 'starting'
  const coherentCatalog = usesInstalledAgentModelCatalog(agent ?? '', hostCoherentCatalog)
  // The host's last list for this agent when this world holds one, else the quiet placeholder until the host answers.
  const firstFrame = () =>
    structuredAgentSessionFirstFrameOptionState(
      agent ?? 'codex',
      optionCatalog,
      modelCatalogCache?.seed({ newLaunch, seedsModel: false, ...(worktree ? { worktree } : {}) }),
      { newLaunch, coherentCatalog }
    )
  // One view serves every chat tab, so each chat keeps its own reader and its last answer on return.
  const [readers] = useState(
    () =>
      new BoundedMap<string, ReturnType<typeof createStructuredAgentSessionOptionsReadOwner>>({
        maxEntries: MAX_RETAINED_CHAT_READERS
      })
  )
  const chatKey = JSON.stringify([agent, sessionId])
  const reader = useMemo(
    () =>
      recomputeOn([agent, optionCatalog], () => {
        const retained = readers.get(chatKey)
        if (retained) {
          return retained
        }
        const created = createStructuredAgentSessionOptionsReadOwner(firstFrame())
        readers.set(chatKey, created)
        return created
      }),
    [readers, chatKey, agent, optionCatalog]
  )
  useEffect(() => () => reader.markAway(), [reader])
  // An older fence's report is stale from the render its fence changes in, before re-attach clears it.
  const projectRuntimeReports = <
    T extends {
      reportedPermissionMode?: string | null
      reportedEffort?: string
      launchPermissionMode?: string
      runningPermissionMode?: string
    }
  >(
    state: T
  ): T => ({
    ...projectRuntimePermission(
      structuredAgentSessionReportsAtFence(state, reader.getSnapshot().support?.fence, fence),
      summary,
      fence
    ),
    ...(typeof summary?.launchPermissionMode === 'string'
      ? { launchPermissionMode: summary.launchPermissionMode }
      : {}),
    ...(typeof summary?.runningPermissionMode === 'string'
      ? { runningPermissionMode: summary.runningPermissionMode }
      : {})
  })
  const { optionState, support } = useSyncExternalStore(reader.subscribe, reader.getSnapshot)
  // The phone forgets its created-session marker after the first accepted options read.
  // The host's never-started flag keeps this chat a new launch, as desktop's
  // launch.kind === 'new' does, so the listed default model stays shown until it starts.
  const launchIsNew = newLaunch || optionState.sessionNeverStarted === true
  const {
    optionStateRef,
    activeOptionRecordRef,
    updateOptionState,
    receiveCatalog,
    invalidate: rawReread
  } = reader
  const reread = useCallback(() => {
    clearInFlightSessionOptions(client, sessionId)
    rawReread()
  }, [client, rawReread, sessionId])
  const { controller, clientGeneration } = useMobileStructuredSelectionController({
    agent,
    client,
    sessionId,
    onRevalidate: reread
  })
  const contextKey = JSON.stringify([agent, sessionId, launchIsNew, worktree, fence, connected])
  const contextRef = useRef({ key: contextKey, client })
  useEffect(() => {
    contextRef.current = { key: contextKey, client }
  }, [contextKey, client])
  const isCurrentContext = useCallback(
    () => contextRef.current.key === contextKey && contextRef.current.client === client,
    [contextKey, client]
  )
  // Projected once per accepted answer so consumers keep stable references between answers.
  const { conversationSupport, imageSupport, threadGoalSupport, rewindSupport } = useMemo(
    () =>
      support && support.sessionId !== null
        ? {
            conversationSupport: {
              sessionId: support.sessionId,
              fence: support.fence,
              commands: support.result.conversationCommands,
              compactInstructions: support.result.compactInstructions === true,
              forkSupport: support.result.forkSupport,
              contextUsage: support.result.contextUsage,
              accountUsage: support.result.accountUsage === true,
              steering: support.result.steering
            },
            imageSupport: {
              sessionId: support.sessionId,
              acceptsImages: support.result.acceptsImages,
              statesPermissionMode: support.result.current?.permissionMode !== undefined
            },
            threadGoalSupport: {
              sessionId: support.sessionId,
              support: support.result.threadGoal,
              reported: support.result.reportedThreadGoal
            },
            rewindSupport: {
              sessionId: support.sessionId,
              fence: support.fence,
              support: support.result.rewind ?? UNSUPPORTED_REWIND,
              contextFloor:
                support.result.contextUsage?.contextFloor ?? support.result.threadGoal?.contextFloor
            }
          }
        : {
            conversationSupport: null,
            imageSupport: null,
            threadGoalSupport: null,
            rewindSupport: null
          },
    [support]
  )
  const eligible =
    !!client &&
    !!sessionId &&
    enabled &&
    !!optionCatalog &&
    (!providerStarting || !launchIsNew || !!sendSelection)
  const attachmentKey = `${clientGeneration}:${agent ?? ''}:${contextKey}`
  // Retire any pending in-flight read when leaving a chat or changing any reader attachment boundary.
  useEffect(() => {
    if (!enabled || !attachmentKey) {
      return
    }
    return () => clearInFlightSessionOptions(client, sessionId)
  }, [client, sessionId, enabled, attachmentKey])
  useEffect(
    () =>
      reader.attach({
        owner: [agent, sessionId, client],
        reset: [contextKey, clientGeneration, enabled, optionCatalog],
        sessionId,
        fence,
        seed: firstFrame,
        controller,
        eligible,
        optionCatalog,
        newLaunch: launchIsNew,
        coherentCatalog,
        authority: () => client?.getGeneration?.(),
        isCurrent: isCurrentContext,
        request: () => {
          if (!client || !sessionId) {
            throw new Error('Options reader is not attached')
          }
          const lease = `${fence ?? ''}:${newLaunch ? 1 : 0}:${coherentCatalog ? 1 : 0}:${attachmentKey}`
          return readInFlightSessionOptions(client, sessionId, lease)
        },
        accepted: () => {
          if (sessionId) {
            forgetMobileCreatedStructuredSession(sessionId)
          }
        }
      }),
    [
      reader,
      agent,
      sessionId,
      client,
      controller,
      contextKey,
      clientGeneration,
      attachmentKey,
      enabled,
      optionCatalog,
      fence,
      newLaunch,
      launchIsNew,
      coherentCatalog,
      eligible,
      isCurrentContext
    ]
  )
  // A turn or host status change rereads within the same lease, as on desktop; it is not a new context.
  // So does a turn row leaving the loaded window, whose context facts only the host's answer still holds.
  const contextRefresh = conversationSupport?.contextUsage ? (unloadedTurnRevisions ?? 0) : 0
  useRereadOnOptionStampChange(chatKey, newLaunch, optionStamp, turnId, contextRefresh, reread)

  return {
    projectRuntimeReports,
    conversationSupport,
    imageSupport,
    threadGoalSupport,
    rewindSupport,
    /** The host's in-doubt rewind latch, from its status feed. */
    rewindBlockedReason: summary?.rewindBlockedReason ?? undefined,
    controller,
    reread,
    receiveCatalog,
    isCurrentContext,
    optionState,
    optionStateRef,
    activeOptionRecordRef,
    providerStarting,
    updateOptionState
  }
}
