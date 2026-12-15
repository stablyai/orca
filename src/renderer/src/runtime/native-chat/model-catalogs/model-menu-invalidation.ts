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
  bumpInvalidationRevision,
  localAgentContext,
  pairedLaunchMutationAgent,
  readInvalidationRevisions
} from './model-menu-invalidation-inputs'

type Watcher = { invalidate: (agents?: ReadonlySet<string>) => void; agent?: string }
type TargetHub = {
  retire: Set<Watcher>
  notify: Set<Watcher>
  syncAntigravity: () => void
  stop: () => void
}
const targetHubs = new Map<string, TargetHub>()

const targetKey = (target: RuntimeClientTarget): string =>
  target.kind === 'local' ? 'local' : `env:${target.environmentId}`

export function modelMenuRequestContext(target: RuntimeClientTarget, agent?: string): string {
  const state = useAppStore.getState()
  const status =
    target.kind === 'environment' ? readRuntimeHostStatusEntry(target.environmentId) : undefined
  const canonical = agent ? optionCatalogAgent(agent) : undefined
  return JSON.stringify(
    target.kind === 'local'
      ? localAgentContext(
          state.settings,
          readLocalRuntimeCapabilitiesOrUnknown(),
          readAntigravityChatCatalogVersion(target),
          agent
        )
      : [
          runtimeEnvironmentContinuityStamp(target.environmentId),
          status?.hostContactEpoch,
          status?.connectionGeneration,
          lastVerifiedRuntimeStatus(status)?.runtimeId,
          readInvalidationRevisions(targetKey(target), canonical),
          ...(!canonical || canonical === 'antigravity'
            ? [readAntigravityChatCatalogVersion(target)]
            : [])
        ]
  )
}

function createTargetHub(target: RuntimeClientTarget, key: string): TargetHub {
  const retire = new Set<Watcher>()
  const notify = new Set<Watcher>()
  const registered = () =>
    readHostStructuredAgentsForRuntime(
      target.kind === 'local'
        ? LOCAL_EXECUTION_HOST_ID
        : toRuntimeExecutionHostId(target.environmentId),
      target.kind === 'local'
        ? null
        : lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(target.environmentId))?.runtimeId
    )
  let agents = registered()
  let agyVersion = readAntigravityChatCatalogVersion(target)
  let stopAgy: (() => void) | undefined
  const emit = (affected?: ReadonlySet<string>) => {
    bumpInvalidationRevision(key, affected)
    for (const watcher of Array.from(retire)) {
      watcher.invalidate(affected)
    }
    for (const watcher of Array.from(notify)) {
      watcher.invalidate(affected)
    }
  }
  const stopAntigravity = () => {
    stopAgy?.()
    stopAgy = undefined
  }
  const syncAntigravity = () => {
    const all = [...retire, ...notify]
    const wantsAgy =
      all.some((w) => w.agent !== undefined && optionCatalogAgent(w.agent) === 'antigravity') ||
      (all.some((w) => w.agent === undefined) &&
        (!agents || agents.some((row) => row.agent === 'antigravity')))
    const supported =
      wantsAgy &&
      (target.kind === 'local' ||
        lastVerifiedRuntimeStatus(
          readRuntimeHostStatusEntry(target.environmentId)
        )?.capabilities?.includes(ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY) === true)
    if (!supported) {
      stopAntigravity()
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
      agents = next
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
          agents = registered()
          syncAntigravity()
          emit()
        })
  const stopStatus =
    target.kind === 'environment'
      ? appRuntimeStatusSubscriptions().subscribeStatusChanges((change) => {
          if (change.ids.has(target.environmentId)) {
            agents = registered()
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
  return {
    retire,
    notify,
    syncAntigravity,
    stop: () => {
      stopAgents()
      stopHost()
      stopStatus?.()
      stopLaunch?.()
      stopAntigravity()
      stopStore?.()
    }
  }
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
  const watcher: Watcher = { invalidate, agent }
  const bucket = phase === 'retire' ? hub.retire : hub.notify
  bucket.add(watcher)
  hub.syncAntigravity()
  return () => {
    bucket.delete(watcher)
    if (hub.retire.size === 0 && hub.notify.size === 0) {
      hub.stop()
      if (targetHubs.get(key) === hub) {
        targetHubs.delete(key)
      }
      return
    }
    hub.syncAntigravity()
  }
}
