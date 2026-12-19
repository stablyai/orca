import {
  agentHookBirthAdmission,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookRolloutConfigSource } from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import { isTelemetryInstallId } from '../../../shared/telemetry/telemetry-settings-types'
import { mainSessionFetch } from '../../network/main-session-fetch'
import {
  latestRolloutConfig,
  parseRolloutConfig,
  recordRolloutPayload,
  resolveRolloutFlag,
  type RolloutConfig
} from '../../updater/rollout/rollout-flags'

const ROLLOUT_FLAG = 'agent-hook-consent' as const
const NUDGE_CAMPAIGN_URL = 'https://orca.dev/whats-new/nudge.json'

type DialFetchResult = { ok: boolean; config: RolloutConfig | null }
let inFlightDialFetch: Promise<DialFetchResult> | null = null

function fetchDialRollout(): Promise<DialFetchResult> {
  return (inFlightDialFetch ??= (async (): Promise<DialFetchResult> => {
    try {
      const res = await mainSessionFetch(NUDGE_CAMPAIGN_URL, { signal: AbortSignal.timeout(5_000) })
      const json: unknown = res.ok ? await res.json() : null
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        return { ok: false, config: null }
      }
      // Persist in background without holding the birth-proof decision on disk I/O.
      void recordRolloutPayload(json)
      return { ok: true, config: parseRolloutConfig(json) }
    } catch {
      return { ok: false, config: null }
    }
  })().finally(() => {
    inFlightDialFetch = null
  }))
}

function readInstallId(getSettings?: () => unknown): string | null {
  try {
    const settings = getSettings?.()
    const telemetry =
      settings && typeof settings === 'object' ? Reflect.get(settings, 'telemetry') : null
    const id =
      telemetry && typeof telemetry === 'object' ? Reflect.get(telemetry, 'installId') : null
    return isTelemetryInstallId(id) && id.trim().length > 0 ? id : null
  } catch {
    return null
  }
}

export type BirthProofRolloutOutcome = {
  admission: AgentHookAdmission
  rolloutConfig: AgentHookRolloutConfigSource
}

/** Resolves the clean-install consent arm from cached flags or one single-flight campaign fetch. */
export async function resolveBirthProofRollout(
  input: { appVersion?: string; installId?: string | null },
  getSettings?: () => unknown,
  defaultAppVersion?: string
): Promise<BirthProofRolloutOutcome> {
  try {
    const installId = input.installId !== undefined ? input.installId : readInstallId(getSettings)
    const appVersion = input.appVersion ?? defaultAppVersion ?? ''
    const initialConfig = latestRolloutConfig()
    const { ok, config } =
      initialConfig !== null ? { ok: true, config: initialConfig } : await fetchDialRollout()
    const resolved = config ?? latestRolloutConfig()
    const rolloutConfig: AgentHookRolloutConfigSource =
      resolved?.[ROLLOUT_FLAG] !== undefined
        ? initialConfig !== null
          ? 'cached'
          : 'fetched'
        : ok || resolved !== null
          ? 'absent_flag'
          : 'failed'
    const treatment = resolveRolloutFlag(ROLLOUT_FLAG, {
      config: resolved,
      appVersion,
      installId
    })
    return {
      admission: agentHookBirthAdmission(treatment ? 'treatment' : 'control'),
      rolloutConfig
    }
  } catch {
    return { admission: agentHookBirthAdmission('control'), rolloutConfig: 'failed' }
  }
}

export function resetBirthProofRolloutForTests(): void {
  inFlightDialFetch = null
}
