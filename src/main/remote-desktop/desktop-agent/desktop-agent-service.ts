import type { RemoteDesktopAgentServiceState } from '../../../shared/remote-desktop/remote-desktop-contract'
import {
  findDesktopAgentBinary,
  parseServiceStatus,
  runDesktopAgentCommand
} from './desktop-agent-process'

/** The Windows service that lets paired devices reach the lock screen and UAC prompts. */
export async function getDesktopAgentServiceState(): Promise<RemoteDesktopAgentServiceState> {
  const binary = await serviceCapableBinary()
  if (!binary) {
    return { kind: 'unsupported' }
  }
  const status = parseServiceStatus(await runDesktopAgentCommand(binary, 'service-status'))
  return {
    kind: 'available',
    installed: status.installed,
    running: status.running,
    outdated: status.installed && status.installedVersion !== status.version
  }
}

/** Shows one UAC prompt; rejects with `cancelled` when the user declines it. */
export async function setDesktopAgentServiceEnabled(
  enabled: boolean
): Promise<RemoteDesktopAgentServiceState> {
  const binary = await serviceCapableBinary()
  if (!binary) {
    return { kind: 'unsupported' }
  }
  await runDesktopAgentCommand(
    binary,
    enabled ? 'install-service-elevated' : 'uninstall-service-elevated'
  )
  return getDesktopAgentServiceState()
}

async function serviceCapableBinary(): Promise<string | null> {
  return process.platform === 'win32' ? findDesktopAgentBinary() : null
}
