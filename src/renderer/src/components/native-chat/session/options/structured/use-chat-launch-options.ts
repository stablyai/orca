import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { firstFrameOptionState } from './structured-agent-session-option-first-frame'
import { structuredAgentSessionSeedCatalog } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  applyStructuredAgentSessionModelCatalog,
  settleStructuredAgentSessionBuiltinCatalog,
  type StructuredAgentSessionOptionState
} from '../../../../../../../shared/agent-session/options/structured-agent-session-options'
import { joinHostModelListingWait } from '../../../../../../../shared/agent-session/options/model-catalog/host-model-listing-waits'
import {
  hostModelCatalogGeneration,
  recordHostModelCatalogSnapshot,
  subscribeHostModelCatalogForgotten
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '../../../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { encodeStructuredAgentSessionOptionValue } from '../../../../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
import type { AgentSessionModelCatalogResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { SessionOptionsSurface } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'

type LaunchOptions = Readonly<Record<string, string>>

export function useChatLaunchOptions({
  scopeKey,
  executionHostId,
  worktreeId,
  agent,
  launchSeed,
  held,
  explicit,
  disabled,
  deferCatalog,
  onPick
}: {
  scopeKey: string | undefined
  executionHostId: string | undefined
  worktreeId: string | undefined
  agent: TuiAgent | null
  launchSeed: LaunchOptions | undefined
  held?: LaunchOptions
  explicit?: LaunchOptions
  disabled?: boolean
  deferCatalog?: boolean
  onPick: (id: string, value: string) => void
}) {
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  const readGeneration = () => (target ? hostModelCatalogGeneration(target) : 0)
  const generation = useSyncExternalStore(subscribeHostModelCatalogForgotten, readGeneration)
  const seedsModel = launchSeed?.model !== undefined
  const { key, seed } = useMemo(
    () => ({
      key: JSON.stringify([scopeKey, executionHostId, agent, worktreeId, generation]),
      seed:
        agent && target
          ? firstFrameOptionState(agent, target, {
              newLaunch: true,
              ...(worktreeId ? { worktree: toRuntimeWorktreeSelector(worktreeId) } : {}),
              seedsModel
            })
          : null
    }),
    [scopeKey, executionHostId, agent, worktreeId, generation, target, seedsModel]
  )
  const [catalog, setCatalog] = useState<{
    key: string
    state: StructuredAgentSessionOptionState
  } | null>(null)

  const [requested, setRequested] = useState<{
    scopeKey?: string
    generation: number
    count: number
  }>()
  const demand =
    requested && requested.scopeKey === scopeKey && requested.generation === generation
      ? requested.count
      : 0
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      agent && usesModelSpecificAcpEfforts(agent) && (!deferCatalog || demand) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const selectedModel = canDiscoverEfforts
    ? (held?.model ?? explicit?.model ?? launchSeed?.model)
    : undefined
  const selectedModelRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    selectedModelRef.current = selectedModel
  }, [selectedModel])
  const baseStateRef = useRef<{ loading: boolean; attempted: Set<string> }>({
    loading: false,
    attempted: new Set()
  })
  useEffect(() => {
    if (!agent || !target || !seed || (deferCatalog && !demand)) {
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
        if (hostModelCatalogGeneration(target) !== generation) {
          return
        }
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
  }, [agent, deferCatalog, demand, generation, key, seed, target, worktreeId])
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
        if (hostModelCatalogGeneration(target) !== generation) {
          return
        }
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
  }, [agent, currentCatalog, demand, demandedModel, generation, key, seed, target, worktreeId])
  const state = currentCatalog ?? seed
  const snapshot = useMemo(
    () =>
      state
        ? structuredAgentSessionShownSnapshot(
            structuredAgentSessionOptionView(state, launchSeed, held ?? {}, explicit)
          ).map((option) => ({
            ...option,
            settable: option.settable && !disabled
          }))
        : [],
    [disabled, explicit, held, launchSeed, state]
  )

  const surface = useMemo<SessionOptionsSurface>(
    () => ({
      getSnapshot: () => snapshot,
      demandModelCatalog: () =>
        setRequested((last) => ({ scopeKey, generation, count: (last?.count ?? 0) + 1 })),
      setOption: async (id, value) => {
        const encoded = encodeStructuredAgentSessionOptionValue(id, value)
        if (encoded !== null && snapshot.some((option) => option.id === id && option.settable)) {
          onPick(id, encoded)
        }
        return { snapshot }
      },
      invokeAction: async () => ({ snapshot }),
      subscribe: () => () => {}
    }),
    [scopeKey, generation, onPick, snapshot]
  )
  return { target, surface, snapshot }
}
