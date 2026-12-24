import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat/settings/native-chat-shell-environment'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import {
  dshGatewayConfigKey,
  normalizeDshLocalGateway,
  readDshGatewayKey,
  type DshGatewayCheck,
  type DshGatewayStatus,
  type DshLocalGateway
} from '../../shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { directFetchWithOsTrust } from '../network/node-system-ca'
import { structuredAgentSettingsEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { resolveLoginShellEnvironment } from '../startup/shell-environment/login-shell-environment'

export async function checkDshGateway(
  getSettings: () => GlobalSettings,
  manualConfigKey?: string
): Promise<DshGatewayCheck | null> {
  const settings = getSettings()
  const gateway = normalizeDshLocalGateway(settings.dshLocalGateway)
  if (!gateway?.enabled) {
    return null
  }
  const configKey = dshGatewayConfigKey(gateway)
  const initialKey = readDshGatewayKey(structuredAgentSettingsEnv('dsh', settings), {})
  const isCurrent = (): boolean => {
    const latest = getSettings()
    const current = normalizeDshLocalGateway(latest.dshLocalGateway)
    return (
      current?.enabled === true &&
      dshGatewayConfigKey(current) === configKey &&
      readDshGatewayKey(structuredAgentSettingsEnv('dsh', latest), {}) === initialKey
    )
  }
  const status = await probeGateway(gateway, settings, manualConfigKey === configKey, () => {
    // Credential and OS trust resolution can outlive the settings that authorized this request.
    if (!isCurrent()) {
      throw new Error('DeepSeek gateway settings changed before sending')
    }
  })
  return isCurrent() ? { configKey, status } : null
}

async function resolveGatewayKey(
  settings: GlobalSettings,
  manual: boolean
): Promise<string | undefined> {
  const override = readDshGatewayKey(structuredAgentSettingsEnv('dsh', settings), {})
  if (override !== undefined) {
    return override
  }

  // Share the login capture across windows. A manual refresh waits for the current profile.
  const { structuredAgentBaseEnvironment } =
    await import('../runtime/agent-session/environment/structured-agent-shell-environment')
  const shellEnv = await resolveLoginShellEnvironment(
    manual ? { startedAfter: Date.now() } : { refreshAfterMs: 60_000 }
  )
  const env = structuredAgentBaseEnvironment({
    shellEnv,
    policy: nativeChatShellEnvironmentPolicy(settings)
  })
  return readDshGatewayKey(env, process.env)
}

async function probeGateway(
  gateway: DshLocalGateway,
  settings: GlobalSettings,
  manual: boolean,
  beforeSend: () => void
): Promise<DshGatewayStatus> {
  try {
    const key = await resolveGatewayKey(settings, manual)
    // An HTTP loopback port can change owners. Only send a key on a refresh for this exact route.
    if (key && !manual && gateway.baseUrl.startsWith('http:')) {
      return 'manual'
    }
    const response = await directFetchWithOsTrust(
      `${gateway.baseUrl}/models`,
      {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(5000)
      },
      beforeSend
    )
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) {
        return 'unauthorized'
      }
      return response.status === 404 || response.status === 405 ? 'unverified' : 'unreachable'
    }
    const result = await readFetchResponseJsonWithinLimit<{ data?: unknown }>(response)
    if (!Array.isArray(result?.data)) {
      return 'unverified'
    }
    return result.data.some((entry) => entry?.id === gateway.model) ? 'connected' : 'model-missing'
  } catch (error) {
    return error instanceof SyntaxError ? 'unverified' : 'unreachable'
  }
}
