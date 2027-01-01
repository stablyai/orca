import { useMobileStructuredOptionState } from './use-mobile-structured-option-state'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { structuredAgentAcceptsImages } from '#shared/agent-session/options/structured-agent-image-support'
import { structuredAgentSessionSeedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionSendSelection,
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionShownSnapshot
} from '#shared/agent-session/options/view/structured-agent-session-option-view'
import { structuredAgentPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { useMobileRegisteredAgent } from '../../agent-session/use-mobile-registered-agent'
import { legacyHostPermissionDescriptor } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import type { MobileStructuredAgentMutate } from '../../agent-session/use-mobile-structured-agent-mutation'
import { useMobileStructuredHeldOptionPicks } from './use-mobile-structured-held-option-picks'
import {
  useMobileHostModelCatalogUpgrade,
  type HostModelCatalogCache
} from './use-mobile-host-model-catalog-upgrade'
import { mobileCreatedStructuredSession } from '../../agent-session/mobile-created-structured-sessions'
import {
  structuredAgentSessionOptionAvailability,
  createStructuredAgentSessionOptionsWriteOwner
} from '#shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { mobileStructuredSessionStatusFeed } from '../../agent-session/mobile-structured-session-status-feed'
import { useMobileAgentDefaultModelConfirm } from './use-mobile-agent-default-model-confirm'
import { useMobileStructuredOptionSurface } from './use-mobile-structured-option-surface'
import { codexBoundModelSnapshot } from '#shared/agent-session/options/view/model-menu-options'
import { lockedStructuredAgentSessionOptionSnapshot } from '#shared/agent-session/options/view/structured-agent-session-option-snapshot'

export function useMobileStructuredAgentOptions(args: {
  agent: string | null
  /** This world's last host lists for the chat's agent; absent, the picker waits for the host. */
  modelCatalogCache?: HostModelCatalogCache | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  fence: number | null
  turnId: string | null
  /** The chat has a turn or a send: its value picks keep the remembered new-chat model. */
  hasTurn?: boolean
  unloadedTurnRevisions: number | undefined
  mutate: MobileStructuredAgentMutate
  /** Shows a held pick the chat refused, or a pick not saved for new chats. */
  onOptionError?: (message: string) => void
  optionStamp?: string
  hostSupport: Pick<
    StructuredAgentSessionHostSupport,
    | 'permissionModes'
    | 'permissionOwn'
    | 'coherentModelCatalog'
    | 'modelEffortDiscovery'
    | 'statusFeed'
    | 'sendSelection'
    | 'sendOptions'
    | 'registeredAgents'
  > | null
}) {
  const {
    agent,
    modelCatalogCache,
    client,
    enabled,
    fence,
    mutate,
    optionStamp,
    sessionId,
    turnId,
    unloadedTurnRevisions,
    hostSupport
  } = args
  const optionCatalog = useMemo(
    () => (agent ? structuredAgentSessionSeedCatalog(agent) : null),
    [agent]
  )
  const createdHere = useMemo(
    () => (sessionId ? mobileCreatedStructuredSession(sessionId) : undefined),
    [sessionId]
  )
  // An options answer made before the account's listing landed listed none of it.
  const {
    projectRuntimeReports,
    optionState,
    optionStateRef,
    activeOptionRecordRef,
    providerStarting,
    updateOptionState,
    conversationSupport,
    imageSupport,
    threadGoalSupport,
    rewindSupport,
    rewindBlockedReason,
    receiveCatalog,
    isCurrentContext,
    controller,
    reread
  } = useMobileStructuredOptionState({
    agent,
    enabled,
    statusFeed: hostSupport?.statusFeed === true,
    fence,
    optionCatalog,
    sessionId,
    turnId,
    unloadedTurnRevisions,
    modelCatalogCache,
    client,
    optionStamp,
    sendSelection: hostSupport?.sendSelection === true,
    newLaunch: createdHere !== undefined,
    worktree: createdHere?.worktree,
    coherentCatalog: hostSupport?.coherentModelCatalog === true,
    onOptionError: args.onOptionError
  })

  // The chat's own options read answers whether its agent takes images; until it does (again), the
  // host's registered agent record answers for it, as on desktop.
  const reportedImages =
    imageSupport?.sessionId === sessionId ? imageSupport.acceptsImages : undefined
  const registeredAgent = useMobileRegisteredAgent(
    client,
    enabled && agent !== null && hostSupport?.registeredAgents === true,
    agent
  )
  const registeredPermissionModes = registeredAgent?.permissionModes
  // Pre-1.4.225 hosts lack per-chat modes; show their actual global agent mode.
  const legacyHostPermissions =
    agent !== null &&
    structuredAgentPermissionModes(agent, registeredPermissionModes) !== null &&
    hostSupport?.permissionModes === false &&
    imageSupport?.sessionId === sessionId &&
    !imageSupport.statesPermissionMode &&
    optionState.permissionMode === null
  const readOptionState = useCallback(
    () =>
      projectRuntimeReports({
        ...structuredAgentSessionOptionView(
          optionStateRef.current,
          undefined,
          controller.overlay()
        ),
        ...(registeredPermissionModes ? { permissionModes: registeredPermissionModes } : {}),
        permissionOwnSupported: hostSupport ? hostSupport.permissionOwn === true : null
      }),
    [controller, projectRuntimeReports, hostSupport?.permissionOwn, registeredPermissionModes]
  )
  // Before attach, picks are held and go out when the fence lands.
  const acceptsPicks = !!client && !!sessionId && enabled
  const appliesOnAttach = acceptsPicks && fence === null
  const boundCodex =
    agent === 'codex' &&
    (args.hasTurn === true || !(optionState.sessionNeverStarted ?? createdHere !== undefined))
  const readBaseOptionSnapshot = useCallback(
    (view = readOptionState()) => {
      const base = structuredAgentSessionShownSnapshot(view)
      const shown = boundCodex ? codexBoundModelSnapshot(base) : base
      const snapshot = legacyHostPermissions ? [...shown, legacyHostPermissionDescriptor()] : shown
      if (!acceptsPicks) {
        return lockedStructuredAgentSessionOptionSnapshot(snapshot)
      }
      // Before attach only the picker's options queue; the composer's mode toggle waits.
      return appliesOnAttach
        ? snapshot.map((row) =>
            row.id === 'interactionMode'
              ? lockedStructuredAgentSessionOptionSnapshot([row])[0]!
              : row
          )
        : snapshot
    },
    [acceptsPicks, appliesOnAttach, boundCodex, legacyHostPermissions, readOptionState]
  )
  const readOptionSnapshot = useCallback(() => {
    const view = readOptionState()
    return structuredAgentSessionOptionAvailability({
      controller,
      view,
      snapshot: readBaseOptionSnapshot(view),
      ready: acceptsPicks,
      providerStarting,
      isCurrentContext
    })
  }, [
    controller,
    readOptionState,
    readBaseOptionSnapshot,
    acceptsPicks,
    providerStarting,
    isCurrentContext
  ])
  const optionSnapshot = readOptionSnapshot()

  const modelOption = optionSnapshot.find((row) => row.id === 'model')
  const demandModelCatalog = useMobileHostModelCatalogUpgrade({
    agent,
    selectedModel:
      hostSupport?.modelEffortDiscovery && modelOption?.kind.type === 'select'
        ? modelOption.kind.currentValue
        : undefined,
    modelCatalogCache,
    client,
    sessionId,
    enabled,
    fence,
    newLaunch: createdHere !== undefined,
    ...(createdHere ? { worktree: createdHere.worktree } : {}),
    hasTurn: args.hasTurn,
    optionCatalog,
    activeOptionRecordRef,
    updateOptionState,
    receiveCatalog
  })

  const held = useMobileStructuredHeldOptionPicks({
    controller,
    mutate,
    fence,
    acceptsPicks,
    isCurrentContext,
    flushQueued: () => writer.flushQueued(),
    readOptionSnapshot,
    onOptionError: args.onOptionError
  })
  const { confirmAgentDefault, agentDefaultPrompt } = useMobileAgentDefaultModelConfirm(sessionId)
  const readWriteContext = () => {
    const currentState = projectRuntimeReports({
      ...optionStateRef.current,
      permissionOwnSupported: hostSupport ? hostSupport.permissionOwn === true : null
    })
    const view = structuredAgentSessionOptionView(currentState, undefined, controller.overlay())
    return {
      controller,
      record: optionStateRef.current.record,
      view,
      snapshot: readBaseOptionSnapshot(),
      savedEffort: () =>
        client && sessionId && hostSupport?.statusFeed
          ? mobileStructuredSessionStatusFeed(client).getSnapshot().get(sessionId)?.effort
          : undefined,
      ready: acceptsPicks,
      providerStarting,
      existingChat: createdHere === undefined || args.hasTurn === true,
      isCurrentContext,
      queues: appliesOnAttach,
      confirmAgentDefault,
      flush: (isCurrent: () => boolean, queued?: boolean) => {
        if (fence !== null) {
          held.sendPicks(isCurrent, queued)
        }
      },
      revalidate: reread,
      revalidateOn: 'refused-current' as const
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
  useLayoutEffect(() => () => writer.detach(), [writer])
  const setStructuredOption = writer.setOption

  // Controls and capture derive from the same queried base and transient operations.
  const sendSelection = useCallback(() => {
    const view = structuredAgentSessionOptionView(
      optionStateRef.current,
      undefined,
      controller.overlay()
    )
    return hostSupport?.sendSelection
      ? structuredAgentSessionMessageSendControl(view, false)
      : hostSupport?.sendOptions
        ? { options: structuredAgentSessionSendSelection(view) }
        : {}
  }, [controller, hostSupport?.sendSelection, hostSupport?.sendOptions])

  const { optionPickerRequest, invokeStructuredOption, optionSurface } =
    useMobileStructuredOptionSurface({
      optionSnapshot,
      admits: writer.admits,
      demandModelCatalog,
      setStructuredOption,
      readOptionSnapshot
    })

  return {
    optionPickerRequest,
    /** The model pick waiting for the person's answer. */
    agentDefaultPrompt,
    conversationCommands:
      conversationSupport?.sessionId === sessionId ? conversationSupport.commands : undefined,
    compactInstructions:
      conversationSupport?.sessionId === sessionId && conversationSupport.compactInstructions,
    /** The options read's word on whether the installed agent forks; absent until it answers. */
    forkSupport:
      conversationSupport?.sessionId === sessionId ? conversationSupport.forkSupport : undefined,
    contextUsageSupport:
      conversationSupport?.sessionId === sessionId ? conversationSupport.contextUsage : undefined,
    /** The options read says `/usage` can show this chat's account. */
    accountUsageReported:
      conversationSupport?.sessionId === sessionId && conversationSupport.accountUsage,
    /** Undefined until this fence's options read answers, or from a host that predates it. */
    steering:
      conversationSupport?.sessionId === sessionId && conversationSupport.fence === fence
        ? conversationSupport.steering
        : undefined,
    threadGoalSupport: threadGoalSupport?.sessionId === sessionId ? threadGoalSupport : null,
    acceptsImages: structuredAgentAcceptsImages(registeredAgent, agent ?? '', reportedImages),
    /** Undefined until this fence's options read answers. */
    rewindSupport:
      rewindSupport?.sessionId === sessionId && rewindSupport.fence === fence
        ? rewindSupport
        : undefined,
    rewindBlockedReason,
    optionSnapshot,
    optionSurface,
    pendingOptionId: writer.pendingOptionId(controller, optionState.record),
    /** Picks are taken but wait for the chat to attach. */
    appliesOnAttach,
    /** A pick made before attach that has not gone out yet. */
    heldPick: held.heldPick,
    setStructuredOption,
    invokeStructuredOption,
    sendSelection
  }
}
