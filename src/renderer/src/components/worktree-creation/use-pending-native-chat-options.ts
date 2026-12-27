import { appStoreActions } from '@/store/actions'
import { codexChatSpeed } from '#shared/native-chat/input/session-options/codex-chat-speed'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { firstFrameOptionState } from '@/lib/agent-session/options/structured-agent-session-option-first-frame'
import { structuredAgentSessionSeedCatalog } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  applyStructuredAgentSessionModelCatalog,
  settleStructuredAgentSessionBuiltinCatalog,
  type StructuredAgentSessionOptionState
} from '../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredLaunchSeedOptions } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { joinHostModelListingWait } from '../../../../shared/agent-session/options/model-catalog/host-model-listing-waits'
import { recordHostModelCatalogSnapshot } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { encodeStructuredAgentSessionOptionValue } from '../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import {
  pendingCreationChatAgent,
  pendingCreationChatOptions,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { rememberChosenModel } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import { usePendingNativeChatHarnessSwitch } from './use-pending-native-chat-harness-switch'
import type { SessionOptionsSurface } from '../../../../shared/native-chat/input/native-chat-session-options'

export function usePendingNativeChatOptions(
  entry: PendingWorktreeCreation | undefined,
  executionHostId: string | undefined,
  worktreeId: string | undefined
) {
  const agent = pendingCreationChatAgent(entry)
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  const key = JSON.stringify([entry?.creationId, executionHostId, agent, worktreeId])
  const [catalog, setCatalog] = useState<{
    key: string
    state: StructuredAgentSessionOptionState
  } | null>(null)
  const [demand, setDemand] = useState(0)
  // A local chat seeds the saved selection and permission default, as its launch will; a paired host names its own.
  const settings = useAppStoreKey('settings')
  const launchSeed = useMemo(
    () =>
      target?.kind === 'local' && agent
        ? structuredLaunchSeedOptions(settings, agent, 'chat')
        : undefined,
    [agent, settings, target?.kind]
  )
  const seedsModel = launchSeed?.model !== undefined
  const seed = useMemo(
    () =>
      agent && target
        ? firstFrameOptionState(agent, target, {
            newLaunch: true,
            ...(worktreeId ? { worktree: toRuntimeWorktreeSelector(worktreeId) } : {}),
            seedsModel
          })
        : null,
    [agent, seedsModel, target, worktreeId]
  )
  const picks = pendingCreationChatOptions(entry)
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      agent && usesModelSpecificAcpEfforts(agent) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const selectedModel = canDiscoverEfforts ? (picks?.model ?? launchSeed?.model) : undefined
  const selectedModelRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    selectedModelRef.current = selectedModel
  }, [selectedModel])
  const baseStateRef = useRef<{ loading: boolean; attempted: Set<string> }>({
    loading: false,
    attempted: new Set()
  })
  useEffect(() => {
    if (!agent || !target || !seed) {
      return
    }
    const baseState = { loading: true, attempted: new Set<string>() }
    baseStateRef.current = baseState
    const initialModel = selectedModelRef.current
    let sentInitialModel = false
    // Re-reads while the host's listing runs; a failed read falls back to the built-in list instead of a dead pill.
    return joinHostModelListingWait(
      `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${key}`,
      () => {
        sentInitialModel = true
        return callStructuredAgentSession<AgentSessionModelCatalogResult>(
          target,
          'agentSession.modelCatalog',
          {
            agent,
            ...(initialModel ? { selectedModel: initialModel } : {}),
            ...(worktreeId ? { worktree: worktreeId } : {}),
            waitForListing: true
          }
        )
      },
      (answer) => {
        if (!answer || !answer.listingInProgress) {
          baseState.loading = false
          if (sentInitialModel && initialModel && answer && !answer.listingInProgress) {
            baseState.attempted.add(initialModel)
          }
        }
        if (answer && worktreeId) {
          // The worktree's chat opens from this answer instead of waiting for its own read.
          recordHostModelCatalogSnapshot(
            target,
            agent,
            toRuntimeWorktreeSelector(worktreeId),
            answer
          )
        }
        setCatalog((previous) => ({
          key,
          state: answer
            ? applyStructuredAgentSessionModelCatalog(
                seed,
                structuredAgentSessionSeedCatalog(agent),
                answer,
                { newLaunch: true }
              )
            : // A failed re-read keeps a list an earlier read already brought.
              settleStructuredAgentSessionBuiltinCatalog(
                previous?.key === key ? previous.state : seed,
                false
              )
        }))
      }
    )
  }, [agent, demand, key, seed, target, worktreeId])
  const currentCatalog = catalog?.key === key ? catalog.state : null
  const demandedModel =
    canDiscoverEfforts &&
    selectedModel &&
    currentCatalog &&
    currentCatalog.catalogSource === 'host' &&
    !currentCatalog.listingInProgress &&
    currentCatalog.catalog?.models.some(
      (row) => row.id === selectedModel && row.effortsKnown === false
    )
      ? selectedModel
      : undefined
  useEffect(() => {
    if (!agent || !target || !seed || !demandedModel || !currentCatalog) {
      return
    }
    const baseState = baseStateRef.current
    if (baseState.loading || baseState.attempted.has(demandedModel)) {
      return
    }
    return joinHostModelListingWait(
      `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${key}\u0000${demandedModel}`,
      () =>
        callStructuredAgentSession<AgentSessionModelCatalogResult>(
          target,
          'agentSession.modelCatalog',
          {
            agent,
            selectedModel: demandedModel,
            ...(worktreeId ? { worktree: worktreeId } : {}),
            waitForListing: true
          }
        ),
      (answer) => {
        if (!answer) {
          baseState.attempted.add(demandedModel)
          return
        }
        if (answer.listingInProgress) {
          return
        }
        baseState.attempted.add(demandedModel)
        if (answer.origin === 'unknown') {
          return
        }
        if (worktreeId) {
          recordHostModelCatalogSnapshot(
            target,
            agent,
            toRuntimeWorktreeSelector(worktreeId),
            answer
          )
        }
        setCatalog({
          key,
          state: applyStructuredAgentSessionModelCatalog(
            seed,
            structuredAgentSessionSeedCatalog(agent),
            answer,
            { newLaunch: true }
          )
        })
      }
    )
  }, [agent, currentCatalog, demand, demandedModel, key, seed, target, worktreeId])
  const state = currentCatalog ?? seed
  const snapshot = useMemo(
    () =>
      state
        ? structuredAgentSessionShownSnapshot(
            agent === 'codex' && picks?.model
              ? structuredAgentSessionOptionView(state, launchSeed, {}, picks)
              : structuredAgentSessionOptionView(state, launchSeed, picks ?? {})
          ).map((option) => ({
            ...option,
            settable: option.settable && entry?.chatInputHandedOff !== true
          }))
        : [],
    [agent, entry?.chatInputHandedOff, launchSeed, picks, state]
  )
  const creationId = entry?.creationId
  const creating = entry?.status === 'creating'
  const surface = useMemo<SessionOptionsSurface>(
    () => ({
      getSnapshot: () => snapshot,
      admits: (id) => creating && snapshot.some((option) => option.id === id && option.settable),
      demandModelCatalog: () => setDemand((count) => count + 1),
      setOption: async (id, value) => {
        const store = useAppStore.getState()
        const current = creationId ? store.pendingWorktreeCreations[creationId] : undefined
        const encoded = encodeStructuredAgentSessionOptionValue(id, value)
        if (
          current &&
          current.status === 'creating' &&
          !current.chatInputHandedOff &&
          pendingCreationChatAgent(current) === agent &&
          encoded !== null &&
          snapshot.some((option) => option.id === id && option.settable)
        ) {
          const options = pendingCreationChatOptions(current)
          const speed =
            agent === 'codex' && id === 'model' && !options?.model && !codexChatSpeed(options)
              ? codexChatSpeed(launchSeed)
              : undefined
          const pick = { ...speed, [id]: encoded }
          if (current.chatLaunchPick) {
            appStoreActions.updatePendingWorktreeCreation(current.creationId, {
              chatLaunchPick: {
                agent: current.chatLaunchPick.agent,
                options: { ...current.chatLaunchPick.options, ...pick }
              }
            })
          } else {
            appStoreActions.updatePendingWorktreeCreation(current.creationId, {
              chatSessionOptions: pick
            })
          }
          if (agent && target && (id === 'model' || id === 'effort')) {
            const model = picks?.model ?? launchSeed?.model
            rememberChosenModel(
              target,
              agent,
              { ...(model ? { model } : {}), [id]: encoded },
              current.creationId
            )
          }
        }
        return { snapshot }
      },
      invokeAction: async () => ({ snapshot }),
      subscribe: () => () => {}
    }),
    [agent, creating, creationId, launchSeed, picks, snapshot, target]
  )
  const harnessSwitch = usePendingNativeChatHarnessSwitch(entry, target, worktreeId)
  return { surface, snapshot, harnessSwitch }
}
