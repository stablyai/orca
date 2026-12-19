import {
  agentHookBirthAdmission,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentHookRolloutConfigSource } from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import { isTelemetryInstallId } from '../../../shared/telemetry/telemetry-settings-types'
import { fetchNudgeWithStatus } from '../../updater/nudges/nudge-campaign'
import { latestRolloutConfig, resolveRolloutFlag } from '../../updater/rollout/rollout-flags'

const ROLLOUT_FLAG = 'agent-hook-consent' as const

export type ActiveAgentHookBirthProof = {
  promise: Promise<void>
  launchRequested: boolean
  releaseRolloutWait: (() => void) | null
}

let activeProof: ActiveAgentHookBirthProof | null = null

export function setActiveAgentHookBirthProof(next: ActiveAgentHookBirthProof): void {
  activeProof = next
}

export function clearActiveAgentHookBirthProof(target: ActiveAgentHookBirthProof): void {
  if (activeProof === target) {
    activeProof = null
  }
}

export function resetPendingAgentHookBirthProofForTests(): void {
  activeProof?.releaseRolloutWait?.()
  activeProof = null
}

/** Set only while a profile created by this launch is still being checked; background writers wait for it. */
export function pendingAgentHookBirthProof(): Promise<void> | null {
  return activeProof?.promise ?? null
}

/** Launch-path waiter: awaits footprint only, settling any still-pending rollout fetch immediately. */
export function pendingAgentHookBirthProofForLaunch(): Promise<void> | null {
  if (!activeProof) {
    return null
  }
  activeProof.launchRequested = true
  activeProof.releaseRolloutWait?.()
  return activeProof.promise
}

/** Resolves `ready` directly when no check is pending, or waits for both without delaying on rollout fetch. */
export function joinPendingAgentHookBirthProof(ready: Promise<unknown>): Promise<unknown> {
  const proof = pendingAgentHookBirthProofForLaunch()
  return proof ? Promise.all([ready, proof]) : ready
}

/** Runs `run` synchronously when no check is pending, or after footprint settles (never waiting on rollout fetch). */
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => Promise<T>): Promise<T>
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => T): T | Promise<T>
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => T | Promise<T>): T | Promise<T> {
  const proof = pendingAgentHookBirthProofForLaunch()
  return proof ? proof.then(run) : run()
}

/** Saved profiles start their hook setup at once, as before; only a profile created by this launch waits. */
export function runAfterAgentHookBirthProof(
  proof: Promise<void> | null,
  startHooks: () => void
): void {
  if (proof) {
    void proof.then(startHooks)
  } else {
    startHooks()
  }
}

function readStoreInstallId(store: object): string | null {
  const getSettings: unknown = Reflect.get(store, 'getSettings')
  if (typeof getSettings !== 'function') {
    return null
  }
  try {
    const settings: unknown = Reflect.apply(getSettings, store, [])
    const telemetry =
      settings !== null && typeof settings === 'object' ? Reflect.get(settings, 'telemetry') : null
    const id =
      telemetry !== null && typeof telemetry === 'object'
        ? Reflect.get(telemetry, 'installId')
        : null
    return isTelemetryInstallId(id) && id.trim().length > 0 ? id : null
  } catch {
    return null
  }
}

export type BirthProofRolloutOptions = {
  isPackaged?: boolean
  appVersion?: string
  installId?: string | null
  fetchRollout?: () => Promise<{ ok: boolean }>
}

export function startBirthProofRollout(store: object, options: BirthProofRolloutOptions) {
  const appEnv = hasAppEnvironment() ? getAppEnvironment() : null
  const isPackaged = options.isPackaged ?? appEnv?.isPackaged() ?? false
  const appVersion = options.appVersion ?? appEnv?.getVersion() ?? ''
  const installId = options.installId !== undefined ? options.installId : readStoreInstallId(store)
  const initialConfig = latestRolloutConfig()
  let fetchState: 'none' | 'pending' | 'ok' | 'failed' = 'none'
  let rolloutFetch: Promise<void> | null = null
  if (initialConfig === null && isPackaged) {
    fetchState = 'pending'
    const fetchRollout = options.fetchRollout ?? fetchNudgeWithStatus
    rolloutFetch = fetchRollout().then(
      (res) => {
        fetchState = res.ok ? 'ok' : 'failed'
      },
      () => {
        fetchState = 'failed'
      }
    )
  }
  return async (
    current: ActiveAgentHookBirthProof,
    remainingMs: number
  ): Promise<{ admission: AgentHookAdmission; rolloutConfig: AgentHookRolloutConfigSource }> => {
    if (rolloutFetch && fetchState === 'pending' && !current.launchRequested && remainingMs > 0) {
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = (): void => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          if (current.releaseRolloutWait === finish) {
            current.releaseRolloutWait = null
          }
          resolve()
        }
        current.releaseRolloutWait = finish
        const timer = setTimeout(finish, remainingMs)
        void rolloutFetch.then(finish)
      })
    }
    const config = latestRolloutConfig()
    const hasFlag = config?.[ROLLOUT_FLAG] !== undefined
    const rolloutConfig: AgentHookRolloutConfigSource = hasFlag
      ? initialConfig !== null || fetchState === 'none'
        ? 'cached'
        : 'fetched'
      : config !== null || fetchState === 'ok' || fetchState === 'none'
        ? 'absent_flag'
        : fetchState === 'failed'
          ? 'failed'
          : 'timeout'
    const treatment = resolveRolloutFlag(ROLLOUT_FLAG, { config, appVersion, installId })
    return {
      admission: agentHookBirthAdmission(treatment ? 'treatment' : 'control'),
      rolloutConfig
    }
  }
}
