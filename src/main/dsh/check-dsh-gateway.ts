import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat/settings/native-chat-shell-environment'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import {
  dshGatewayConfigKey,
  dshGatewayInheritsShellKey,
  normalizeDshLocalGateway,
  readDshGatewayKey,
  type DshGatewayCheck,
  type DshGatewayStatus,
  type DshLocalGateway
} from '../../shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { directFetchWithOsTrust } from '../network/node-system-ca'
import type { Store } from '../persistence/loading-store/store'
import { resolveLoginShellEnvironment } from '../startup/shell-environment/login-shell-environment'
import { currentDshGatewayKey, gatewayKeyOverride } from './dsh-gateway-key'

export type DshGatewayStore = Pick<Store, 'getSettings' | 'onSettingsApplied'>

type ManualGatewayCheck = {
  configKey: string
  confirm: (gateway: DshLocalGateway, signal: AbortSignal) => Promise<boolean>
}

const GATEWAY_KEY_CHANGED = new Error('DeepSeek gateway key changed before sending')

export async function checkDshGateway(
  store: DshGatewayStore,
  manual?: ManualGatewayCheck
): Promise<DshGatewayCheck | null> {
  const settings = store.getSettings()
  const gateway = normalizeDshLocalGateway(settings.dshLocalGateway)
  if (!gateway?.enabled) {
    return null
  }
  const configKey = dshGatewayConfigKey(gateway)
  const confirm = manual?.configKey === configKey ? manual.confirm : undefined
  const pending = watchGatewaySettings(store, settings, configKey)
  try {
    const status = await probeGateway(gateway, settings, confirm, pending)
    return pending.isCurrent() ? { configKey, status } : null
  } finally {
    pending.stop()
  }
}

function watchGatewaySettings(store: DshGatewayStore, settings: GlobalSettings, configKey: string) {
  const controller = new AbortController()
  const initialKey = gatewayKeyOverride(settings)
  const inheritsKey = dshGatewayInheritsShellKey(settings, process.platform)
  const matches = (latest: GlobalSettings): boolean => {
    const current = normalizeDshLocalGateway(latest.dshLocalGateway)
    return (
      current?.enabled === true &&
      dshGatewayConfigKey(current) === configKey &&
      gatewayKeyOverride(latest) === initialKey &&
      (initialKey !== undefined ||
        dshGatewayInheritsShellKey(latest, process.platform) === inheritsKey)
    )
  }
  // A disabled route stays revoked even if the same settings are restored before dispatch.
  const stop = store.onSettingsApplied((_, next) => {
    if (!matches(next)) {
      controller.abort()
    }
  })
  const isCurrent = () => !controller.signal.aborted && matches(store.getSettings())
  return { signal: controller.signal, isCurrent, stop }
}

async function resolveGatewayKey(
  settings: GlobalSettings,
  manual: boolean
): Promise<string | undefined> {
  const override = gatewayKeyOverride(settings)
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
  confirm: ManualGatewayCheck['confirm'] | undefined,
  pending: ReturnType<typeof watchGatewaySettings>
): Promise<DshGatewayStatus> {
  try {
    const key = await resolveGatewayKey(settings, Boolean(confirm))
    const requiresConsent = key && gateway.baseUrl.startsWith('http:')
    if (
      requiresConsent &&
      (!confirm || !pending.isCurrent() || !(await confirm(gateway, pending.signal)))
    ) {
      return 'manual'
    }
    const response = await directFetchWithOsTrust(
      `${gateway.baseUrl}/models`,
      {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.any([pending.signal, AbortSignal.timeout(5000)])
      },
      () => {
        if (!pending.isCurrent()) {
          throw new Error('DeepSeek gateway settings changed before sending')
        }
        if (currentDshGatewayKey(settings, process.env) !== key) {
          throw GATEWAY_KEY_CHANGED
        }
      }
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
    if (error === GATEWAY_KEY_CHANGED) {
      return gateway.baseUrl.startsWith('http:') ? 'manual' : 'unverified'
    }
    return error instanceof SyntaxError ? 'unverified' : 'unreachable'
  }
}
