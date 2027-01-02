import {
  structuredSessionSelectionAuthority,
  structuredSessionSelectionController
} from '../../../../../lib/agent-session/options/structured-agent-session-selection-controller'
import { useStructuredSessionSelectionReads } from './use-structured-session-selection-reads'
import { applyRuntimePermissionReport } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
import { useStructuredAgentSessionPermissionStatus } from '../../status/structured-agent-session-status-hooks'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentSessionOptionCatalog } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { usesInstalledAgentModelCatalog } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { StructuredAgentSessionOptionState } from '#shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionReportsAtFence } from '#shared/agent-session/options/reconciliation/structured-agent-session-runtime-reports'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { structuredAgentSessionOptionView } from '#shared/agent-session/options/view/structured-agent-session-option-view'
import {
  AGENT_SESSION_SEND_SELECTION_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY
} from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  useStructuredAgentSessionHostCapability,
  useStructuredAgentSessionOwnPermissionState,
  structuredAgentSessionHostKey
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { readRegisteredAgentPermissionModes } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { recomputeOn } from '@/lib/recompute-on'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { onProviderAccountOrderChanged } from '@/lib/provider-accounts/provider-account-order-window-event'
import { structuredAgentSessionOptionStamp } from '#shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { createStructuredAgentSessionOptionsReadOwner } from '#shared/agent-session/options/reconciliation/structured-agent-session-options-read-owner'
import { runtimeEnvironmentLifetime } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

import { firstFrameOptionState } from '@/lib/agent-session/options/structured-agent-session-option-first-frame'

/** The picker's option state for one session: seeded, kept across its fences, re-read each turn. */
export function useStructuredAgentSessionOptionState(args: {
  agent: AgentType
  transportEnabled: boolean
  optionCatalog: AgentSessionOptionCatalog | null
  identity: string
  fence: number | null
  sessionId: string
  target: RuntimeClientTarget
  /** Launch context used to read the host’s saved model listing. */
  newLaunch: boolean
  worktree?: string
  seedsModel: boolean
  providerVisible: boolean
  providerStarting: boolean
  /** The option values the host's status carries: a pick made on another device moves it. */
  hostOptionStamp: string
  readsBeforeStart: boolean
  turnId: string | null
  unloadedTurnRevisions: number | undefined
  onProviderObserved?: (agent: AgentType, providerSwitchedAtFence: number) => void
  providerSwitchFence?: number | null
}) {
  const {
    agent,
    fence,
    identity,
    newLaunch,
    onProviderObserved,
    optionCatalog,
    providerSwitchFence,
    seedsModel,
    providerStarting,
    providerVisible,
    readsBeforeStart,
    sessionId,
    target,
    worktree
  } = args
  const { permissionReport, launchPermissionMode, runningPermissionMode, observation } =
    useStructuredAgentSessionPermissionStatus(sessionId, target, fence, agent, providerSwitchFence)
  const authority = structuredSessionSelectionAuthority(target)
  const controller = structuredSessionSelectionController(target, sessionId, agent)
  const hostKey = structuredAgentSessionHostKey(target)
  const lifetime =
    target.kind === 'environment'
      ? runtimeEnvironmentLifetime(target.environmentId).signal
      : 'local'
  const owner = useMemo(
    () => [agent, sessionId, hostKey, identity, lifetime],
    [agent, sessionId, hostKey, identity, lifetime]
  )
  const reader = useMemo(
    () =>
      recomputeOn([owner], () =>
        createStructuredAgentSessionOptionsReadOwner(
          firstFrameOptionState(agent, target, {
            newLaunch,
            seedsModel,
            ...(worktree ? { worktree } : {})
          })
        )
      ),
    [owner, agent, target, newLaunch, seedsModel, worktree]
  )
  const readerSnapshot = useSyncExternalStore(reader.subscribe, reader.getSnapshot)
  const { optionState } = readerSnapshot
  const acceptedSupport = recomputeOn([readerSnapshot], () => reader.supportFor(owner))
  // Projected once per accepted answer so consumers keep stable references between answers.
  const conversationSupport = useMemo(
    () =>
      acceptedSupport && acceptedSupport.sessionId !== null
        ? {
            sessionId: acceptedSupport.sessionId,
            commands: acceptedSupport.result.conversationCommands,
            compactInstructions: acceptedSupport.result.compactInstructions === true,
            accountUsage: acceptedSupport.result.accountUsage,
            threadGoal: acceptedSupport.result.threadGoal,
            reportedThreadGoal: acceptedSupport.result.reportedThreadGoal,
            contextUsage: acceptedSupport.result.contextUsage,
            acceptsImages: acceptedSupport.result.acceptsImages,
            steering: acceptedSupport.result.steering,
            canSwitchAccount: acceptedSupport.result.canSwitchAccount === true,
            canSwitchAntigravityAccount:
              acceptedSupport.result.canSwitchAntigravityAccount === true,
            rewind: acceptedSupport.result.rewind ?? {
              supported: false as const,
              reason: 'unsupported' as const
            },
            forkSupport: acceptedSupport.result.forkSupport,
            fence: acceptedSupport.fence
          }
        : null,
    [acceptedSupport]
  )
  const contextRefresh = conversationSupport?.contextUsage ? (args.unloadedTurnRevisions ?? 0) : 0
  const {
    optionStateRef,
    activeOptionRecordRef,
    updateOptionState,
    receiveCatalog,
    invalidate: rereadOptions
  } = reader
  const takesSelection = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_SEND_SELECTION_RUNTIME_CAPABILITY
  )
  const contextKey = JSON.stringify([identity, hostKey, newLaunch, worktree, fence, observation])
  const contextRef = useRef(contextKey)
  useEffect(() => {
    contextRef.current = contextKey
  }, [contextKey])
  const isCurrentContext = useCallback(() => contextRef.current === contextKey, [contextKey])
  const coherentCatalog = usesInstalledAgentModelCatalog(
    agent,
    useStructuredAgentSessionHostCapability(target, AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY)
  )
  useEffect(
    () =>
      reader.attach({
        owner,
        reset: [contextKey, authority, controller],
        sessionId,
        fence,
        seed: () =>
          firstFrameOptionState(agent, target, {
            newLaunch,
            seedsModel,
            ...(worktree ? { worktree } : {})
          }),
        controller,
        eligible:
          providerVisible &&
          (!providerStarting || readsBeforeStart || takesSelection) &&
          optionCatalog !== null,
        optionCatalog,
        newLaunch,
        coherentCatalog,
        authority: () => structuredSessionSelectionAuthority(target),
        isCurrent: () => isCurrentContext() && controller.isCurrent(),
        request: () =>
          controller.request((options) =>
            callStructuredAgentSession(target, 'agentSession.options', { sessionId }, options)
          ),
        ...(onProviderObserved ? { onProviderObserved } : {})
      }),
    [
      reader,
      owner,
      agent,
      sessionId,
      hostKey,
      identity,
      controller,
      contextKey,
      authority,
      fence,
      target,
      newLaunch,
      seedsModel,
      worktree,
      providerVisible,
      providerStarting,
      readsBeforeStart,
      takesSelection,
      optionCatalog,
      coherentCatalog,
      isCurrentContext,
      onProviderObserved
    ]
  )

  const seenContextRefresh = useRef(contextRefresh)
  useEffect(() => {
    if (contextRefresh !== seenContextRefresh.current) {
      seenContextRefresh.current = contextRefresh
      rereadOptions()
    }
  }, [contextRefresh, rereadOptions])
  const orderHostId = getRuntimeTargetHostId(target)
  const watchesRemoteOrder =
    target.kind === 'environment' && (agent === 'claude' || agent === 'codex')
  useEffect(
    () =>
      watchesRemoteOrder
        ? onProviderAccountOrderChanged(() => rereadOptions(), orderHostId)
        : undefined,
    [watchesRemoteOrder, orderHostId, rereadOptions]
  )
  const answered = acceptedSupport?.result
  const answeredOptionStamp = answered
    ? structuredAgentSessionOptionStamp({
        ...answered.current,
        steering: answered.steering,
        ultracode: answered.current.ultracode?.toString(),
        fastMode: answered.current.fastMode?.toString()
      })
    : ''
  useStructuredSessionSelectionReads({
    controller,
    target,
    authority,
    hostOptionStamp: args.hostOptionStamp,
    answeredOptionStamp,
    turnId: args.turnId,
    rereadOptions
  })
  const permissionOwnSupport = useStructuredAgentSessionOwnPermissionState(target)
  const permissionOwnSupported =
    permissionOwnSupport === 'unknown' ? null : permissionOwnSupport === 'supported'
  useHostStructuredAgentsVersion()
  const registeredPermissionModes = readRegisteredAgentPermissionModes(args.agent, orderHostId)
  const optionView = useCallback(
    (
      state: StructuredAgentSessionOptionState,
      seed: Readonly<Record<string, string>> | undefined,
      explicit?: Readonly<Record<string, string>>
    ) => ({
      ...applyRuntimePermissionReport(
        structuredAgentSessionOptionView(
          // An older fence's report is stale from the render its fence changes in, before re-attach clears it.
          structuredAgentSessionReportsAtFence(state, reader.supportFor(owner)?.fence, fence),
          seed,
          controller.overlay(),
          explicit
        ),
        permissionReport
      ),
      ...(registeredPermissionModes ? { permissionModes: registeredPermissionModes } : {}),
      ...(launchPermissionMode === undefined ? {} : { launchPermissionMode }),
      ...(runningPermissionMode === undefined ? {} : { runningPermissionMode }),
      permissionOwnSupported
    }),
    [
      reader,
      owner,
      controller,
      permissionReport,
      registeredPermissionModes,
      launchPermissionMode,
      runningPermissionMode,
      fence,
      permissionOwnSupported
    ]
  )
  const takesSendOptions = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY
  )

  const support =
    args.transportEnabled && conversationSupport?.sessionId === sessionId
      ? conversationSupport
      : null
  return {
    // What the picker shows and a send carries.
    optionView,
    controller,
    takesSelection,
    takesSendOptions,
    conversationSupport: support,
    sessionSupport: {
      acceptsImages: support?.acceptsImages,
      canSwitchAccount: support?.canSwitchAccount,
      canSwitchAntigravityAccount: support?.canSwitchAntigravityAccount
    },
    rereadOptions,
    receiveCatalog,
    isCurrentContext,
    optionState,
    optionStateRef,
    activeOptionRecordRef,
    updateOptionState
  }
}
