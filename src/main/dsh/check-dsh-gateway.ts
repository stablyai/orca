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
import { resolveLoginShellEnvironment } from '../startup/shell-environment/login-shell-environment'

export async function checkDshGateway(settings: GlobalSettings): Promise<DshGatewayCheck | null> {
  const gateway = normalizeDshLocalGateway(settings.dshLocalGateway)
  if (!gateway?.enabled) {
    return null
  }
  return {
    configKey: dshGatewayConfigKey(gateway),
    status: await probeGateway(gateway, settings)
  }
}

async function probeGateway(
  gateway: DshLocalGateway,
  settings: GlobalSettings
): Promise<DshGatewayStatus> {
  try {
    const { resolveHostStructuredAgentLaunchEnvironment } =
      await import('../runtime/agent-session/launch/structured-agent-launch-support')
    // Await the first login profile, then reuse the snapshot without starting a shell on each poll.
    await resolveLoginShellEnvironment()
    const env = await resolveHostStructuredAgentLaunchEnvironment('dsh', settings, true)
    const key = readDshGatewayKey(env, process.env)
    const response = await directFetchWithOsTrust(`${gateway.baseUrl}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(5000)
    })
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
