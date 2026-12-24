import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import {
  DSH_GATEWAY_KEY_ENV,
  normalizeDshLocalGateway,
  type DshGatewayStatus
} from '../../shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { directFetchWithOsTrust } from '../network/node-system-ca'

export async function checkDshGateway(
  settings: Pick<GlobalSettings, 'dshLocalGateway' | 'agentDefaultEnv'>
): Promise<DshGatewayStatus | null> {
  const gateway = normalizeDshLocalGateway(settings.dshLocalGateway)
  if (!gateway?.enabled) {
    return null
  }
  const key =
    readEnvironmentVariable(settings.agentDefaultEnv?.dsh ?? {}, DSH_GATEWAY_KEY_ENV) ??
    process.env[DSH_GATEWAY_KEY_ENV]
  try {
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
