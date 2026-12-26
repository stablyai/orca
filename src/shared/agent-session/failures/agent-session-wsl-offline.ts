import { AUTOMATION_RUN_FAILURE_COPY } from '../../automations/history/automation-run-failure-copy'
import { wslSetVersion2Command } from '../../remote-runtime/wsl-hosts/wsl-host-failure-copy'

/** A chat whose folder is in a local WSL project while the bridge is offline. */
export type AgentSessionWslOffline = {
  distro: string
  /** Set where moving the project isn't the way back: a Windows drive, or its project's workspace. */
  place?: 'drive' | 'driveProject'
}

/** On `launchPreparationFailed`: the offline WSL project that refused the start. */
export type AgentSessionWslOfflineField = { wslOffline?: AgentSessionWslOffline }

export const LAUNCH_PREPARATION_COPY = {
  launchPreparationFailed:
    "Orca couldn't prepare {{agent}} to start on the computer running this chat.",
  wslOffline: AUTOMATION_RUN_FAILURE_COPY.wslBridgeOffline,
  wslDriveOffline: AUTOMATION_RUN_FAILURE_COPY.wslBridgeOfflineDrive,
  wslDriveWorkspaceOffline:
    'This workspace is inside {{distro}}, which Orca no longer opens from Windows. Remove it from Orca (its files stay in {{distro}}), or open it from a WSL terminal.'
} as const

export function readAgentSessionWslOffline(value: unknown): AgentSessionWslOffline | undefined {
  if (typeof value !== 'object' || value === null || !('distro' in value)) {
    return undefined
  }
  const { distro } = value
  if (typeof distro !== 'string' || !distro) {
    return undefined
  }
  const place = 'place' in value ? value.place : undefined
  return place === 'drive' || place === 'driveProject' ? { distro, place } : { distro }
}

export function wslOfflineField(from: { wslOffline?: unknown }): AgentSessionWslOfflineField {
  const wslOffline = readAgentSessionWslOffline(from.wslOffline)
  return wslOffline ? { wslOffline } : {}
}

/** Null for a start that failed for another reason. */
export function wslOfflineSentence(
  offline: AgentSessionWslOffline | undefined,
  say: (
    id: keyof typeof LAUNCH_PREPARATION_COPY,
    values: { distro: string; command: string }
  ) => string
): string | null {
  if (!offline) {
    return null
  }
  const { distro, place } = offline
  return say(
    place === 'drive'
      ? 'wslDriveOffline'
      : place === 'driveProject'
        ? 'wslDriveWorkspaceOffline'
        : 'wslOffline',
    { distro, command: wslSetVersion2Command(distro) }
  )
}
