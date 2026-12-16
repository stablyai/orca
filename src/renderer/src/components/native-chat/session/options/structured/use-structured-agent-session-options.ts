import { useNativeChatPaneLifetimeEffect } from '../../../pane/ownership/native-chat-pane-lifetime'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  structuredAgentSteerInterrupts,
  useHostStructuredAgent
} from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { structuredAgentSessionDefaultModelChoice } from '../../../../../../../shared/structured-agent-session-default-model-choice'
import { useStructuredAgentSessionModelDefaultWrite } from './use-structured-agent-session-model-default-write'
import type { StructuredAgentSessionOptionsArgs } from './structured-agent-session-options-contract'
import { toast } from 'sonner'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { isAgentCliUpdateAgent } from '../../../../../../../shared/agent-launch/installation/agent-cli-update'
import { structuredAgentSessionSeedCatalog } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import type { SessionOptionsSurface } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  lockedStructuredAgentSessionOptionSnapshot,
  structuredAgentSessionOptionSnapshot
} from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import {
  createStructuredAgentSessionOptionsWriteOwner,
  structuredAgentSessionOptionAvailability
} from '../../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { structuredAgentSessionShownSnapshot } from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { useHostModelCatalogUpgrade } from '../catalog/use-host-model-catalog-upgrade'
import {
  sessionOptionsCliUpdateFromView,
  useNativeChatCliUpdate
} from '../../../host-access/native-chat-cli-update'
import { useStructuredAgentSessionOptionState } from './use-structured-agent-session-option-state'
import { useStructuredAgentSessionModelDefault } from './use-structured-agent-session-model-default'
import { AGENT_SESSION_DEFAULT_MODEL_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { agentSessionWriteFailureText } from '../../../messages/notices/agent-session-write-notice-text'
import {
  flushStructuredSessionSelectionOptions,
  holdStructuredAgentSessionLaunchOption
} from '@/lib/agent-session/launch/structured-agent-session-launch-options'

export function useStructuredAgentSessionOptions(args: StructuredAgentSessionOptionsArgs) {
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
    optionPicks,
    writes,
    beginOptionWrite,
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

  const acceptsPicks = (!transportEnabled || fence !== null) && launch?.seedPending !== true
  // Default needs a chat the host already holds; before that, a pick is held for the launch.
  const offersDefault =
    useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_DEFAULT_MODEL_RUNTIME_CAPABILITY
    ) &&
    transportEnabled &&
    fence !== null

  // A host that takes no per-message options would apply a pick to the turn already running.
  const acceptsTurnPicks =
    acceptsPicks && (!(args.isWorking ?? turnId !== null) || takesSendOptions || takesSelection)
  const interactionReadyRef = useRef(acceptsPicks)
  const lockSnapshotRef = useRef(
    (
      snapshot: ReturnType<typeof structuredAgentSessionOptionSnapshot>,
      _view: typeof optionState
    ) => snapshot
  )
  const lockSnapshot = (
    snapshot: ReturnType<typeof structuredAgentSessionOptionSnapshot>,
    view: typeof optionState
  ) => {
    // Default stays choosable even where the host lists no model to pick; locks still apply.
    const choices = offersDefault
      ? snapshot.map((descriptor) =>
          descriptor.id === 'model'
            ? {
                ...descriptor,
                settable: true,
                defaultChoice: structuredAgentSessionDefaultModelChoice(view)
              }
            : descriptor
        )
      : snapshot
    return !acceptsPicks
      ? lockedStructuredAgentSessionOptionSnapshot(choices)
      : !acceptsTurnPicks
        ? choices.map((descriptor) =>
            descriptor.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
              ? descriptor
              : { ...descriptor, settable: false, disabledReason: 'host-update-required' as const }
          )
        : choices
  }
  useLayoutEffect(() => {
    interactionReadyRef.current = acceptsPicks
    lockSnapshotRef.current = lockSnapshot
  })
  const renderedView = optionView(optionState, launchSeedOptions, launch?.explicitOptions)
  const optionSnapshot = structuredAgentSessionOptionAvailability({
    controller,
    view: renderedView,
    snapshot: lockSnapshot(structuredAgentSessionShownSnapshot(renderedView), renderedView),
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

  const readWriteContext = () => {
    const view = optionView(optionStateRef.current, launchSeedOptions, launch?.explicitOptions)
    return {
      controller,
      record: optionStateRef.current.record,
      view,
      snapshot: lockSnapshotRef.current(structuredAgentSessionOptionSnapshot(view), view),
      ready: acceptsPicks && writes.current.count === 0 && interactionReadyRef.current,
      providerStarting,
      existingChat: !newLaunch || args.hasTurn === true,
      isCurrentContext,
      ...(!transportEnabled || fence === null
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
  const setStructuredOption = writer.setOption
  const writeModelDefault = useStructuredAgentSessionModelDefaultWrite(args.mutate, {
    controller,
    activeOptionRecordRef,
    isCurrentContext,
    updateOptionState,
    optionPicks,
    writes,
    beginOptionWrite
  })
  const setOption = useCallback(
    async (id: string, value: string | boolean) => {
      await setStructuredOption(id, value)
      const view = optionView(optionStateRef.current, launchSeedOptions, launch?.explicitOptions)
      return { snapshot: lockSnapshotRef.current(structuredAgentSessionShownSnapshot(view), view) }
    },
    [launch?.explicitOptions, launchSeedOptions, optionStateRef, optionView, setStructuredOption]
  )
  const resetModel = useStructuredAgentSessionModelDefault({
    agent,
    target,
    mutate: writeModelDefault,
    source: {
      controller,
      activeOptionRecordRef,
      isCurrentContext,
      updateOptionState,
      rereadOptions
    }
  })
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
      ...(offersDefault
        ? {
            resetOption: async (id: string) => {
              // A busy host that takes no per-message options would apply it to the running turn.
              if (id === 'model' && acceptsTurnPicks) {
                await resetModel()
              }
              return { snapshot: optionSnapshot }
            }
          }
        : {}),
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

  const steerInterrupts =
    transportEnabled &&
    structuredAgentSteerInterrupts(
      hostAgent,
      support?.fence === fence ? support.steering : undefined
    )
  const fullSessionSupport = { ...sessionSupport, steerInterrupts }
  return {
    conversationCommands: support?.commands ?? [],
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
    /** Undefined until this fence's options read answers. */
    rewind: support?.fence === fence ? support.rewind : undefined,
    /** Undefined until this fence's options read answers, or from a host that predates forks. */
    forkSupport: support?.fence === fence ? support.forkSupport : undefined,
    optionSnapshot,
    optionSurface,
    setStructuredOption,
    sendSource: {
      optionStateRef,
      optionPicks,
      optionView,
      controller,
      takesSendOptions,
      takesSelection
    },
    unavailable: hostCatalog.unavailable
  }
}
