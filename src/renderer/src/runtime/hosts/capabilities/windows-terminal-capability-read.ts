import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isSharedBotEnvironment } from '../shared-bot-hosts/shared-bot-environment'
import type { WindowsTerminalCapabilities } from './windows-terminal-capabilities'

const READ_OPTIONS = { timeoutMs: 15_000 }
const UNAVAILABLE_CAPABILITIES: WindowsTerminalCapabilities = {
  wslAvailable: false,
  wslDistros: [],
  pwshAvailable: false,
  gitBashAvailable: false,
  hostPlatform: null,
  isLoading: false
}

async function readHostPlatform(target: RuntimeClientTarget): Promise<NodeJS.Platform | null> {
  // status.get also waits for hardware and updater facts that this computer's window does not need.
  const status =
    target.kind === 'local'
      ? await window.api.runtime.getStatus()
      : await callRuntimeRpc(target, 'status.get', undefined, READ_OPTIONS)
  return status.hostPlatform ?? null
}

async function readSshHostCapabilities(
  target: RuntimeClientTarget,
  connectionId: string
): Promise<WindowsTerminalCapabilities> {
  const capabilities = await callRuntimeRpc(
    target,
    'preflight.detectRemoteWindowsTerminalCapabilities',
    { connectionId },
    READ_OPTIONS
  )
  return { ...capabilities, wslDistros: capabilities.wslDistros ?? [], isLoading: false }
}

/** The shells `target` offers; one it cannot answer for reads as missing. */
export async function readWindowsTerminalCapabilities(
  target: RuntimeClientTarget,
  sshConnectionId?: string | null
): Promise<WindowsTerminalCapabilities> {
  if (target.kind === 'environment' && isSharedBotEnvironment(target.environmentId)) {
    return UNAVAILABLE_CAPABILITIES
  }
  if (sshConnectionId) {
    return readSshHostCapabilities(target, sshConnectionId).catch(() => ({
      wslAvailable: false,
      wslDistros: [],
      pwshAvailable: false,
      gitBashAvailable: false,
      hostPlatform: null,
      isLoading: false
    }))
  }

  const isAvailable = (
    method: 'host.wsl.isAvailable' | 'host.pwsh.isAvailable' | 'host.gitBash.isAvailable'
  ): Promise<boolean> => callRuntimeRpc(target, method, undefined, READ_OPTIONS).catch(() => false)

  const [wslAvailable, wslDistros, pwshAvailable, gitBashAvailable, hostPlatform] =
    await Promise.all([
      isAvailable('host.wsl.isAvailable'),
      callRuntimeRpc(target, 'host.wsl.listDistros', undefined, READ_OPTIONS).catch(() => []),
      isAvailable('host.pwsh.isAvailable'),
      isAvailable('host.gitBash.isAvailable'),
      readHostPlatform(target).catch(() => null)
    ])
  return {
    // A non-empty list can invalidate the negative cache after the parallel probe read it.
    wslAvailable:
      wslAvailable || (wslDistros.length > 0 && (await isAvailable('host.wsl.isAvailable'))),
    wslDistros,
    pwshAvailable,
    gitBashAvailable,
    hostPlatform,
    isLoading: false
  }
}
