import { useChatMemberLimits } from '@/lib/bots/use-bot-member-limit'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { useNativeChatPaneLifetimeEffect } from '../../../pane/ownership/native-chat-pane-lifetime'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  structuredAgentSteerInterrupts,
  useHostStructuredAgent
} from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { StructuredAgentSessionOptionsArgs } from './structured-agent-session-options-contract'
import { toast } from 'sonner'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { reportOrcaOpenedChatUsed } from '@/store/native-chat/orca-opened-chats'
import { isAgentCliUpdateAgent } from '../../../../../../../shared/agent-launch/installation/agent-cli-update'
import { structuredAgentSessionSeedCatalog } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import type { SessionOptionsSurface } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { codexBoundModelSnapshot } from '#shared/agent-session/options/view/model-menu-options'
import {
  lockedStructuredAgentSessionOptionSnapshot,
  structuredAgentSessionOptionSnapshot
} from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import {
  createStructuredAgentSessionOptionsWriteOwner,
  structuredAgentSessionOptionAvailability
} from '../../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { structuredAgentSessionShownSnapshot } from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { PICKED_IDS } from '../controls/native-chat-harness-switcher-options'
import { useHostModelCatalogUpgrade } from '../catalog/use-host-model-catalog-upgrade'
import {
  sessionOptionsCliUpdateFromView,
  useNativeChatCliUpdate
} from '../../../host-access/native-chat-cli-update'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionStatusForProvider } from '../../status/structured-agent-session-status-hooks'
import { useStructuredAgentSessionOptionState } from './use-structured-agent-session-option-state'
import { useConfirmAgentDefaultModel } from '@/lib/agent-session/options/use-confirm-agent-default-model'
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import {
  flushStructuredSessionSelectionOptions,
  holdStructuredAgentSessionLaunchOption
} from '@/lib/agent-session/launch/structured-agent-session-launch-options'

export function useStructuredAgentSessionOptions(
  args: StructuredAgentSessionOptionsArgs &
    Pick<
      Parameters<typeof useStructuredAgentSessionOptionState>[0],
      'onProviderObserved' | 'providerSwitchFence'
    >
) {
  const { agent, fence, launch, providerVisible, sessionId, transportEnabled, turnId } = args
  const environmentId = args.target.kind === 'environment' ? args.target.environmentId : null
  const target = useMemo(() => runtimeTargetForOwnerEnvironment(environmentId), [environmentId])
  const hostAgent = useHostStructuredAgent(target, agent)
  const capturePresentation = args.capturePresentation
  const providerStarting = args.providerStarting ?? false
  const matchingLaunch =
    args.launch && (!args.launch.agent || args.launch.agent === agent) ? args.launch : undefined
  const newLaunch = matchingLaunch?.kind === 'new'
  const launchSeedOptions = matchingLaunch?.seedOptions
  const optionCatalog = useMemo(() => structuredAgentSessionSeedCatalog(agent), [agent])
  const {
    optionView,
    takesSendOptions,
    optionState,
    optionStateRef,
    activeOptionRecordRef,
    controller,
    takesSelection,
    updateOptionState,
    rereadOptions,
    receiveCatalog,
    isCurrentContext,
    conversationSupport: support,
    sessionSupport
  } = useStructuredAgentSessionOptionState({
    ...args,
    optionCatalog,
    identity: `${agent}:${sessionId}`,
    fence,
    sessionId,
    target,
    newLaunch,
    ...(launch?.worktree ? { worktree: launch.worktree } : {}),
    seedsModel: launchSeedOptions?.model !== undefined,
    providerVisible,
    providerStarting,
    hostOptionStamp: args.hostOptionStamp ?? '',
    // Before start only resumed chats have recorded model evidence; new chats must wait instead of showing a guess.
    readsBeforeStart: launch?.kind !== 'new',
    turnId,
    unloadedTurnRevisions: args.unloadedTurnRevisions
  })

  const acceptsPicks = launch?.seedPending !== true
  // Published but not attached: picks queue and go out when the fence lands.
  const appliesOnAttach = acceptsPicks && transportEnabled && fence === null
  const boundCodex =
    agent === 'codex' &&
    (args.hasTurn === true ||
      args.providerRunning ||
      !(optionState.sessionNeverStarted ?? newLaunch))

  const interactionReadyRef = useRef(acceptsPicks)
  const lockSnapshotRef = useRef(
    (snapshot: ReturnType<typeof structuredAgentSessionOptionSnapshot>) => snapshot
  )
  const limits = useChatMemberLimits(target, sessionId)
  const lockSnapshot = (snapshot: ReturnType<typeof structuredAgentSessionOptionSnapshot>) => {
    const scoped = boundCodex ? codexBoundModelSnapshot(snapshot) : snapshot
    return (
      acceptsPicks && !appliesOnAttach
        ? scoped
        : scoped.flatMap((row) =>
            appliesOnAttach && PICKED_IDS.has(row.id)
              ? row
              : lockedStructuredAgentSessionOptionSnapshot([row])
          )
    ).map((row) => {
      const said = row.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID ? limits.bot : limits.chat
      return said ? { ...row, settable: false, disabledReason: { said } } : row
    })
  }
  useLayoutEffect(() => {
    interactionReadyRef.current = acceptsPicks
    lockSnapshotRef.current = lockSnapshot
  })
  const publishedPick = newLaunch && !args.hasTurn ? matchingLaunch.publishedPick : undefined
  const pickerOptions = launch?.explicitOptions ?? publishedPick
  const renderedView = optionView(optionState, launchSeedOptions, pickerOptions)
  const optionSnapshot = structuredAgentSessionOptionAvailability({
    controller,
    view: renderedView,
    snapshot: lockSnapshot(structuredAgentSessionShownSnapshot(renderedView)),
    ready: acceptsPicks,
    providerStarting,
    isCurrentContext
  })
  const modelOption = optionSnapshot.find((row) => row.id === 'model')
  const hostCatalog = useHostModelCatalogUpgrade({
    agent,
    selectedModel: modelOption?.kind.type === 'select' ? modelOption.kind.currentValue : undefined,
    sessionId,
    target,
    optionCatalog,
    enabled: args.isVisible,
    transportEnabled,
    // A resumed conversation may keep its own model, so only a new one runs the listed default.
    newLaunch,
    ...(launch?.worktree ? { worktree: launch.worktree } : {}),
    hasTurn: args.hasTurn,
    fence,
    turnId,
    reportedUnpickedModel:
      newLaunch && launchSeedOptions?.model === undefined && optionState.catalogSource === 'live',
    ...(args.providerRunning ? { providerRunning: true } : {}),
    activeOptionRecordRef,
    updateOptionState,
    receiveCatalog
  })

  const confirmAgentDefault = useConfirmAgentDefaultModel()
  const readWriteContext = () => {
    const view = optionView(optionStateRef.current, launchSeedOptions, pickerOptions)
    return {
      controller,
      record: optionStateRef.current.record,
      view,
      snapshot: lockSnapshotRef.current(structuredAgentSessionOptionSnapshot(view)),
      savedEffort: () =>
        structuredAgentSessionStatusForProvider(
          getStructuredAgentSessionStatusFeed(target).getSnapshot().get(sessionId),
          agent,
          args.providerSwitchFence
        )?.effort,
      ready: acceptsPicks && interactionReadyRef.current,
      providerStarting,
      existingChat: !newLaunch || args.hasTurn === true,
      isCurrentContext,
      queues: appliesOnAttach,
      ...(!transportEnabled
        ? {
            hold: (id: string, encoded: string, view: typeof optionState) =>
              holdStructuredAgentSessionLaunchOption(sessionId, id, encoded, view)
          }
        : {}),
      flush: () => {
        if (fence !== null) {
          void flushStructuredSessionSelectionOptions(target, sessionId, fence, controller)
        }
      },
      capturePresentation,
      ...(confirmAgentDefault ? { confirmAgentDefault } : {}),
      presentFailure: (failure: Parameters<typeof agentSessionWriteFailureText>[0]) =>
        toast.error(agentSessionWriteFailureText(failure, 'option')),
      revalidate: rereadOptions,
      revalidateOn: 'settled' as const
    }
  }
  const writeContextRef = useRef(readWriteContext)
  useLayoutEffect(() => {
    writeContextRef.current = readWriteContext
  })
  const writer = useMemo(
    () => createStructuredAgentSessionOptionsWriteOwner(() => writeContextRef.current()),
    []
  )
  useNativeChatPaneLifetimeEffect(useCallback(() => () => writer.detach(), [writer]))
  useEffect(() => {
    if (acceptsPicks && transportEnabled && fence !== null) {
      writer.flushQueued()
    }
  }, [acceptsPicks, controller, fence, transportEnabled, writer])
  // A pick still queued when the chat leaves view must not overwrite a newer one on return.
  useEffect(() => () => writer.dropQueued(), [controller, writer])
  const setStructuredOption = writer.setOption
  const setOption = useCallback(
    async (id: string, value: string | boolean) => {
      reportOrcaOpenedChatUsed(sessionId)
      await setStructuredOption(id, value)
      return {
        snapshot: lockSnapshotRef.current(
          structuredAgentSessionShownSnapshot(
            optionView(optionStateRef.current, launchSeedOptions, pickerOptions)
          )
        )
      }
    },
    [pickerOptions, launchSeedOptions, optionStateRef, optionView, sessionId, setStructuredOption]
  )
  const { demandModelCatalog } = hostCatalog
  // The updated CLI lists the models it was too old for.
  const cliUpdate = useNativeChatCliUpdate(target, agent, demandModelCatalog)
  // Opening the model picker refreshes this agent's CLI update & 5-min model list on demand.
  const checkCliUpdate = useCallback(() => {
    if (isAgentCliUpdateAgent(agent)) {
      void useAppStore
        .getState()
        .checkAgentCliUpdatesOnOpen(target, { agents: [agent], refreshModelList: true })
    }
  }, [agent, target])
  const surfaceCliUpdate = useMemo(() => sessionOptionsCliUpdateFromView(cliUpdate), [cliUpdate])
  const optionSurface = useMemo<SessionOptionsSurface>(
    () => ({
      getSnapshot: () => optionSnapshot,
      demandModelCatalog,
      checkCliUpdate,
      ...(surfaceCliUpdate ? { cliUpdate: surfaceCliUpdate } : {}),
      admits: writer.admits,
      setOption,
      invokeAction: async () => ({ snapshot: optionSnapshot }),
      subscribe: () => () => {}
    }),
    [setOption, optionSnapshot, demandModelCatalog, checkCliUpdate, writer, surfaceCliUpdate]
  )

  const agentSteerInterrupts = structuredAgentSteerInterrupts(
    hostAgent,
    support?.fence === fence ? support.steering : undefined
  )
  const fullSessionSupport = {
    ...sessionSupport,
    steerInterrupts: transportEnabled && agentSteerInterrupts
  }
  return {
    conversationCommands: support?.commands,
    compactInstructions: support?.compactInstructions === true,
    /** Absent unless this host and session can change the goal. */
    accountUsage: support?.accountUsage,
    threadGoal: support?.threadGoal,
    /** A goal only the agent's own `/goal` changes; absent from a host that predates it. */
    reportedThreadGoal: support?.reportedThreadGoal,
    /** Absent from a host that predates it or a session that writes no context facts. */
    contextUsage: support?.contextUsage,
    /** Absent from a host that predates it, and until the options read answers. */
    ...fullSessionSupport,
    sessionSupport: fullSessionSupport,
    /** Known before the chat is live, for a send held until it is. */
    agentSteerInterrupts,
    /** Undefined until this fence's options read answers. */
    rewind: support?.fence === fence ? support.rewind : undefined,
    /** Undefined until this fence's options read answers, or from a host that predates forks. */
    forkSupport: support?.fence === fence ? support.forkSupport : undefined,
    optionSnapshot,
    optionSurface,
    setStructuredOption,
    sendSource: { optionStateRef, optionView, takesSendOptions, takesSelection, publishedPick },
    unavailable: hostCatalog.unavailable
  }
}
