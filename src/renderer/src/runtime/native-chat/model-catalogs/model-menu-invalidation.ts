import { useAppStore } from '@/store/index'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { optionCatalogAgent } from '../../../../../shared/agent-session/options/option-catalog-agent'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeHostAgentLaunchSettings } from '../../agent-launch-settings/agent-launch-settings-transport'
import { subscribeRuntimeHostContactRegained } from '../../hosts/connections/runtime-host-contact-regained'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from '../../hosts/capabilities/local-runtime-capabilities'
import {
  observeAntigravityChatSignIn,
  readAntigravityChatCatalogVersion,
  subscribeAntigravityChatSignIns
} from '../../provider-accounts/sign-in/antigravity-chat-sign-in-status'
import {
  readHostStructuredAgentsForRuntime,
  subscribeHostStructuredAgents
} from '../agent-catalogs/host-structured-agents'
import { runtimeEnvironmentContinuityStamp } from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  affectedAgentsForLocalSettingsChange,
  localAgentContext,
  pairedLaunchMutationAgent
} from './model-menu-invalidation-inputs'

type Watcher = { invalidate: (agents?: ReadonlySet<string>) => void }
type TargetHub = {
  attach: (
    invalidate: (agents?: ReadonlySet<string>) => void,
    agent: string | undefined,
    phase: 'retire' | 'notify'
  ) => () => void
  readRevisions: (canonical?: string) => readonly number[]
}
let nextInvalidationRevision = 0
const targetHubs = new Map<string, TargetHub>()

const targetKey = (target: RuntimeClientTarget): string =>
  target.kind === 'local' ? 'local' : `env:${target.environmentId}`

export function modelMenuRequestContext(target: RuntimeClientTarget, agent?: string): string {
  const state = useAppStore.getState()
  const status =
    target.kind === 'environment' ? readRuntimeHostStatusEntry(target.environmentId) : undefined
  const canonical = agent ? optionCatalogAgent(agent) : undefined
  const revisions =
    targetHubs.get(targetKey(target))?.readRevisions(canonical) ?? (canonical ? [0, 0] : [0])
  return JSON.stringify(
    target.kind === 'local'
      ? localAgentContext(
          state.settings,
          readLocalRuntimeCapabilitiesOrUnknown(),
          readAntigravityChatCatalogVersion(target),
          revisions,
          agent
        )
      : [
          runtimeEnvironmentContinuityStamp(target.environmentId),
          status?.hostContactEpoch,
          status?.connectionGeneration,
          lastVerifiedRuntimeStatus(status)?.runtimeId,
          revisions,
          ...(!canonical || canonical === 'antigravity'
            ? [readAntigravityChatCatalogVersion(target)]
            : [])
        ]
  )
}

function createTargetHub(target: RuntimeClientTarget, key: string): TargetHub {
  const retire = new Set<Watcher>()
  const notify = new Set<Watcher>()
  let anyRev = 0
  let hostRev = 0
  const agentRevs = new Map<string, number>()
  const registered = () =>
    readHostStructuredAgentsForRuntime(
      target.kind === 'local'
        ? LOCAL_EXECUTION_HOST_ID
        : toRuntimeExecutionHostId(target.environmentId),
      target.kind === 'local'
        ? null
        : lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(target.environmentId))?.runtimeId
    )
  let agents: ReturnType<typeof registered>
  let agentsAllowAgy = true
  const refreshAgents = (next = registered()) => {
    agents = next
    agentsAllowAgy = !agents || agents.some((row) => row.agent === 'antigravity')
  }
  refreshAgents()
  let explicitAgyCount = 0
  let unscopedCount = 0
  let agyVersion = readAntigravityChatCatalogVersion(target)
  let stopAgy: (() => void) | undefined
  const emit = (affected?: ReadonlySet<string>) => {
    const rev = ++nextInvalidationRevision
    anyRev = rev
    if (!affected) {
      hostRev = rev
    } else {
      for (const agent of affected) {
        agentRevs.set(optionCatalogAgent(agent), rev)
      }
    }
    for (const bucket of [retire, notify]) {
      for (const watcher of Array.from(bucket)) {
        watcher.invalidate(affected)
      }
    }
  }
  const syncAntigravity = () => {
    const supported =
      (explicitAgyCount > 0 || (unscopedCount > 0 && agentsAllowAgy)) &&
      (target.kind === 'local' ||
        lastVerifiedRuntimeStatus(
          readRuntimeHostStatusEntry(target.environmentId)
        )?.capabilities?.includes(ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY) === true)
    if (!supported) {
      stopAgy?.()
      stopAgy = undefined
      return
    }
    if (stopAgy) {
      return
    }
    agyVersion = readAntigravityChatCatalogVersion(target)
    const releaseObserve = observeAntigravityChatSignIn(target)
    const releaseSignIn = subscribeAntigravityChatSignIns(() => {
      const next = readAntigravityChatCatalogVersion(target)
      if (next !== agyVersion) {
        agyVersion = next
        emit(new Set(['antigravity']))
      }
    })
    stopAgy = () => {
      releaseSignIn()
      releaseObserve()
    }
  }
  const stopAgents = subscribeHostStructuredAgents(() => {
    const next = registered()
    if (next !== agents) {
      refreshAgents(next)
      syncAntigravity()
      emit()
    }
  })
  let capabilities = readLocalRuntimeCapabilitiesOrUnknown()
  const stopHost =
    target.kind === 'local'
      ? subscribeLocalRuntimeCapabilitiesKnown((next) => {
          if (!structuralValuesEqual(next, capabilities)) {
            capabilities = next
            emit()
          }
        })
      : subscribeRuntimeHostContactRegained(target.environmentId, () => {
          refreshAgents()
          syncAntigravity()
          emit()
        })
  const stopStatus =
    target.kind === 'environment'
      ? appRuntimeStatusSubscriptions().subscribeStatusChanges((change) => {
          if (change.ids.has(target.environmentId)) {
            refreshAgents()
            syncAntigravity()
          }
        })
      : undefined
  const stopLaunch =
    target.kind === 'environment'
      ? subscribeHostAgentLaunchSettings((owner, mutation) => {
          if (owner.environmentId === target.environmentId) {
            const affected = pairedLaunchMutationAgent(mutation)
            if (affected !== null) {
              emit(affected === undefined ? undefined : new Set([affected]))
            }
          }
        })
      : undefined
  let settings = useAppStore.getState().settings
  const stopStore =
    target.kind === 'local'
      ? useAppStore.subscribe((state) => {
          const previous = settings
          settings = state.settings
          if (state.settings !== previous) {
            const affected = affectedAgentsForLocalSettingsChange(previous, state.settings)
            if (affected) {
              emit(affected === 'all' ? undefined : affected)
            }
          }
        })
      : undefined
  const hub: TargetHub = {
    readRevisions: (canonical) => (canonical ? [hostRev, agentRevs.get(canonical) ?? 0] : [anyRev]),
    attach: (invalidate, agent, phase) => {
      const watcher: Watcher = { invalidate }
      const bucket = phase === 'retire' ? retire : notify
      const agyDelta = agent !== undefined && optionCatalogAgent(agent) === 'antigravity' ? 1 : 0
      const unscopedDelta = agent === undefined ? 1 : 0
      bucket.add(watcher)
      explicitAgyCount += agyDelta
      unscopedCount += unscopedDelta
      syncAntigravity()
      return () => {
        if (!bucket.delete(watcher)) {
          return
        }
        explicitAgyCount -= agyDelta
        unscopedCount -= unscopedDelta
        if (retire.size === 0 && notify.size === 0) {
          stopAgents()
          stopHost()
          stopStatus?.()
          stopLaunch?.()
          stopAgy?.()
          stopAgy = undefined
          stopStore?.()
          if (targetHubs.get(key) === hub) {
            targetHubs.delete(key)
          }
          return
        }
        syncAntigravity()
      }
    }
  }
  return hub
}

/** Events only; subscriptions live with committed consumers or outstanding requests. */
export function subscribeModelMenuInvalidation(
  target: RuntimeClientTarget,
  invalidate: (agents?: ReadonlySet<string>) => void,
  agent?: string,
  phase: 'retire' | 'notify' = 'notify'
) {
  const key = targetKey(target)
  const hub = targetHubs.get(key) ?? createTargetHub(target, key)
  targetHubs.set(key, hub)
  return hub.attach(invalidate, agent, phase)
}
