import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WakaTimeActivityEvent,
  WakaTimeHealthCheckResult,
  WakaTimeOpenProject,
  WakaTimeStatusSnapshot
} from '../../../../shared/wakatime/wakatime-types'

const WAKATIME_RPC_TIMEOUT_MS = 15_000
const WAKATIME_CLI_RPC_TIMEOUT_MS = 60_000

export function getWakaTimeHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? target.environmentId : 'local'
}

export function isWakaTimeMethodUnsupportedError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase()
  return (
    message.includes('unknown method') ||
    message.includes('method not found') ||
    message.includes('unsupported method') ||
    message.includes('not implemented')
  )
}

export async function getWakaTimeStatusForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local') {
    if (window.api.wakatime) {
      return window.api.wakatime.getStatus()
    }
    return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.getStatus', undefined, {
      timeoutMs: WAKATIME_RPC_TIMEOUT_MS
    })
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.getStatus', undefined, {
    timeoutMs: WAKATIME_RPC_TIMEOUT_MS
  })
}

export function recordWakaTimeActivityForHost(
  target: RuntimeClientTarget,
  event: WakaTimeActivityEvent
): void {
  if (target.kind === 'local') {
    if (window.api.wakatime) {
      window.api.wakatime.recordActivity(event)
      return
    }
  }
  void callRuntimeRpc(target, 'wakatime.recordActivity', event, {
    timeoutMs: WAKATIME_RPC_TIMEOUT_MS
  }).catch(() => {})
}

export async function syncWakaTimeOpenProjectsForHost(
  target: RuntimeClientTarget,
  projects: WakaTimeOpenProject[]
): Promise<boolean> {
  if (target.kind === 'local' && window.api.wakatime) {
    window.api.wakatime.syncOpenProjects(projects)
    return true
  }
  try {
    await callRuntimeRpc(
      target,
      'wakatime.syncOpenProjects',
      { projects },
      { timeoutMs: WAKATIME_RPC_TIMEOUT_MS }
    )
    return true
  } catch {
    return false
  }
}

export async function flushWakaTimeForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.flush()
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.flush', undefined, {
    timeoutMs: WAKATIME_CLI_RPC_TIMEOUT_MS
  })
}

export async function toggleWakaTimePauseForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.togglePause()
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.togglePause', undefined, {
    timeoutMs: WAKATIME_RPC_TIMEOUT_MS
  })
}

export async function setWakaTimeApiKeyForHost(
  target: RuntimeClientTarget,
  apiKey: string
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.setApiKey(apiKey)
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(
    target,
    'wakatime.setApiKey',
    { apiKey },
    { timeoutMs: WAKATIME_RPC_TIMEOUT_MS }
  )
}

export async function clearWakaTimeApiKeyForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.clearApiKey()
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.clearApiKey', undefined, {
    timeoutMs: WAKATIME_RPC_TIMEOUT_MS
  })
}

export async function setWakaTimeOAuthTokenForHost(
  target: RuntimeClientTarget,
  token: string
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.setOAuthToken(token)
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(
    target,
    'wakatime.setOAuthToken',
    { token },
    { timeoutMs: WAKATIME_RPC_TIMEOUT_MS }
  )
}

export async function clearWakaTimeOAuthTokenForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.clearOAuthToken()
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(
    target,
    'wakatime.clearOAuthToken',
    undefined,
    { timeoutMs: WAKATIME_RPC_TIMEOUT_MS }
  )
}

export async function installWakaTimeCliForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.installCli()
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.installCli', undefined, {
    timeoutMs: WAKATIME_CLI_RPC_TIMEOUT_MS
  })
}

export async function refreshWakaTimeTodayForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeStatusSnapshot | null> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.refreshToday()
  }
  return callRuntimeRpc<WakaTimeStatusSnapshot | null>(target, 'wakatime.refreshToday', undefined, {
    timeoutMs: WAKATIME_CLI_RPC_TIMEOUT_MS
  })
}

export async function runWakaTimeHealthCheckForHost(
  target: RuntimeClientTarget
): Promise<WakaTimeHealthCheckResult> {
  if (target.kind === 'local' && window.api.wakatime) {
    return window.api.wakatime.healthCheck()
  }
  return callRuntimeRpc<WakaTimeHealthCheckResult>(target, 'wakatime.healthCheck', undefined, {
    timeoutMs: WAKATIME_CLI_RPC_TIMEOUT_MS
  })
}
