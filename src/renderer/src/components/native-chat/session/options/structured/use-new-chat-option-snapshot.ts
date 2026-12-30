import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { applyAgentCopy, findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { firstFrameOptionState } from '@/lib/agent-session/options/structured-agent-session-option-first-frame'
import { structuredAgentSessionSeedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  applyStructuredAgentSessionModelCatalog,
  settleStructuredAgentSessionBuiltinCatalog,
  type StructuredAgentSessionOptionState
} from '#shared/agent-session/options/structured-agent-session-options'
import { structuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { joinHostModelListingWait } from '#shared/agent-session/options/model-catalog/host-model-listing-waits'
import { recordHostModelCatalogSnapshot } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '#shared/agent-session/options/view/structured-agent-session-option-view'

import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'

type LaunchSeedSettings = GlobalSettings | null | undefined

function createLaunchSeedSelector(agent: TuiAgent | null, agentCopy?: string) {
  let previous: LaunchSeedSettings
  let seed: ReturnType<typeof structuredLaunchSeedOptions>
  return (settings: LaunchSeedSettings) => {
    if (settings !== previous) {
      if (agentCopy) {
        const copy = findAgentCopy(settings, agentCopy)
        seed =
          settings && copy && copy.agent === agent
            ? structuredLaunchSeedOptions(applyAgentCopy(settings, copy), agent)
            : undefined
      } else {
        seed = agent ? structuredLaunchSeedOptions(settings, agent, 'chat') : undefined
      }
      previous = settings
    }
    return seed
  }
}

/** What a new chat shows. Its create replaces the saved selection once a pick names a model, so the picks alone count then. */
export function newChatOptionDescriptors(
  state: StructuredAgentSessionOptionState,
  seed: Readonly<Record<string, string>> | undefined,
  picks: Readonly<Record<string, string>> | undefined
): SessionOptionDescriptor[] {
  return structuredAgentSessionShownSnapshot(
    picks?.model
      ? structuredAgentSessionOptionView(state, seed, {}, picks)
      : structuredAgentSessionOptionView(state, seed, picks ?? {})
  )
}

/** The model and options a chat that has no session yet would start with, from its host's listing. */
export function useNewChatOptionSnapshot({
  scope,
  agent,
  picks,
  executionHostId,
  worktreeId,
  hostSeed,
  locked = false
}: {
  /** Names the chat to be, so another one starts its own read. */
  scope: string | undefined
  agent: TuiAgent | null
  /** What the user chose over the saved defaults. */
  picks: Readonly<Record<string, string>> | undefined
  executionHostId: string | undefined
  worktreeId: string | undefined
  /** What a paired server said the chat starts with; without it, its listing's default stands. */
  hostSeed?: Readonly<Record<string, string>>
  locked?: boolean
}) {
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  // A view the user left stops waiting for the host, and asks again once it is back.
  const shown = useAppStateViewActive()
  const key = JSON.stringify([scope, executionHostId, agent, worktreeId])
  // Empty names no worktree, as the snapshots key such a chat.
  const worktree = worktreeId ? toRuntimeWorktreeSelector(worktreeId) : ''
  const [catalog, setCatalog] = useState<{
    key: string
    state: StructuredAgentSessionOptionState
    unavailable?: AgentSessionUnavailable
  } | null>(null)
  const [demand, setDemand] = useState(0)
  // A local chat seeds the saved selection and permission default, as its launch will; a paired host names its own.
  const selectSeed = useMemo(
    () => createLaunchSeedSelector(agent, picks?.agentCopy),
    [agent, picks?.agentCopy]
  )
  const localSeed = useAppStoreKeyWhen(
    target?.kind === 'local' && agent !== null,
    'settings',
    useShallow(selectSeed),
    undefined
  )
  const launchSeed = localSeed ?? hostSeed
  const seedsModel = launchSeed?.model !== undefined
  const seed = useMemo(
    () =>
      agent && target
        ? firstFrameOptionState(agent, target, {
            newLaunch: true,
            worktree,
            seedsModel
          })
        : null,
    [agent, seedsModel, target, worktree]
  )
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
    if (!shown || !agent || !target || !seed) {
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
        return callStructuredAgentSession(target, 'agentSession.modelCatalog', {
          agent,
          ...(initialModel ? { selectedModel: initialModel } : {}),
          ...(worktreeId ? { worktree: worktreeId } : {}),
          waitForListing: true
        })
      },
      (answer) => {
        if (!answer || !answer.listingInProgress) {
          baseState.loading = false
          if (sentInitialModel && initialModel && answer && !answer.listingInProgress) {
            baseState.attempted.add(initialModel)
          }
        }
        if (answer) {
          // The next new chat there opens from this answer instead of waiting for its own read.
          recordHostModelCatalogSnapshot(target, agent, worktree, answer)
        }
        setCatalog((previous) => ({
          key,
          // A failed re-read says nothing about whether the agent can start.
          unavailable: answer
            ? answer.unavailable
            : previous?.key === key
              ? previous.unavailable
              : undefined,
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
  }, [agent, demand, key, seed, shown, target, worktree, worktreeId])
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
    if (!shown || !agent || !target || !seed || !demandedModel || !currentCatalog) {
      return
    }
    const baseState = baseStateRef.current
    if (baseState.loading || baseState.attempted.has(demandedModel)) {
      return
    }
    return joinHostModelListingWait(
      `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${key}\u0000${demandedModel}`,
      () =>
        callStructuredAgentSession(target, 'agentSession.modelCatalog', {
          agent,
          selectedModel: demandedModel,
          ...(worktreeId ? { worktree: worktreeId } : {}),
          waitForListing: true
        }),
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
        recordHostModelCatalogSnapshot(target, agent, worktree, answer)
        setCatalog({
          key,
          unavailable: answer.unavailable,
          state: applyStructuredAgentSessionModelCatalog(
            seed,
            structuredAgentSessionSeedCatalog(agent),
            answer,
            { newLaunch: true }
          )
        })
      }
    )
  }, [agent, currentCatalog, demand, demandedModel, key, seed, shown, target, worktree, worktreeId])
  const state = currentCatalog ?? seed
  const snapshot = useMemo(
    () =>
      state
        ? newChatOptionDescriptors(state, launchSeed, picks).map((option) => ({
            ...option,
            settable: option.settable && !locked
          }))
        : [],
    [locked, launchSeed, picks, state]
  )
  const demandModelCatalog = useCallback(() => setDemand((count) => count + 1), [])
  return {
    target,
    snapshot,
    demandModelCatalog,
    launchSeed,
    chosenModel: picks?.model ?? launchSeed?.model,
    catalog: state?.catalog,
    /** Until the host's list arrives a model is named from its id alone. */
    listed: state?.catalogSource !== 'seed',
    unavailable: catalog?.key === key ? catalog.unavailable : undefined
  }
}
