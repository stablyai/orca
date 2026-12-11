/** What a chat refused in a Windows-opened WSL folder can do instead: run it on a WSL host. */

import { wslHostMovableDistroOfPath } from '../../shared/file-access/wsl-paths'
import { wslHostsAcceptNewWork } from '../wsl/host-lifecycle/wsl-host-gate'
import {
  isWslHostsSettingOn,
  type WslHostsSetting
} from '../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { getWslHostService } from '../wsl/host-lifecycle/wsl-host-service-instance'
import {
  AgentLaunchSurfaceRefusedAfterEffectsError,
  AgentLaunchSurfaceUnavailableError
} from './agent-launch-surface-refusal'

export type WslHostChatFacts = { settingOn: boolean; hostAdded: boolean }

export type WslHostChatRecovery = { wslDistro: string; nextSteps: string[] }

/** Read only to word a WSL refusal's next steps. */
// Why: callers pass narrower settings slices; isWslHostsSettingOn reads the one field it needs.
export type WslHostChatSettingsSource = { requireStore?: () => { getSettings(): object | null } }

function readWslHostsSettingOn(source: WslHostChatSettingsSource): boolean {
  try {
    const settings: WslHostsSetting | null | undefined = source.requireStore?.().getSettings()
    return isWslHostsSettingOn(settings)
  } catch {
    return false
  }
}

/** Null where this launch can't add WSL hosts, which the renderer's offer also requires. */
function wslHostChatFactsReader(
  settingOn: () => boolean
): (distro: string) => Promise<WslHostChatFacts | null> {
  return async (distro) => {
    const service = getWslHostService()
    if (!service || !wslHostsAcceptNewWork() || !service.hasServerFiles()) {
      return null
    }
    return { settingOn: settingOn(), hostAdded: await service.isKnownDistro(distro) }
  }
}

/** Null for a Windows drive reached through the distro, or while WSL hosts can't be added. */
export async function wslHostChatRecovery(
  workspacePath: string | undefined,
  readFacts: (distro: string) => Promise<WslHostChatFacts | null>
): Promise<WslHostChatRecovery | null> {
  const distro = workspacePath ? wslHostMovableDistroOfPath(workspacePath) : null
  const facts = distro ? await readFacts(distro) : null
  if (!distro || !facts) {
    return null
  }
  const move = `choose “Move to ${distro} host…” on the project in the sidebar, then launch the chat there.`
  const setup = [
    ...(facts.settingOn ? [] : ['turn on Settings → Remote Orca servers → WSL distros as hosts']),
    ...(facts.hostAdded
      ? []
      : [`add ${distro} as a host (Add a project → Add remote host → Add WSL distro)`])
  ]
  return {
    wslDistro: distro,
    nextSteps: [
      `Chat works when the project runs on the ${distro} WSL host. In Orca, ${[...setup, move].join(', then ')}`,
      'Or run the same command with --surface terminal to start the agent in a terminal.'
    ]
  }
}

/** Adds the WSL host path to a WSL refusal, before or after the launch made its workspace; any other
 *  error passes through unchanged. */
export async function withWslHostChatRecovery(
  error: unknown,
  workspacePath: string | undefined,
  settings: WslHostChatSettingsSource
): Promise<unknown> {
  const afterEffects = error instanceof AgentLaunchSurfaceRefusedAfterEffectsError
  if (
    !(afterEffects || error instanceof AgentLaunchSurfaceUnavailableError) ||
    error.reason !== 'wsl_execution_runtime'
  ) {
    return error
  }
  const recovery = await wslHostChatRecovery(
    workspacePath,
    wslHostChatFactsReader(() => readWslHostsSettingOn(settings))
  ).catch(() => null)
  if (!recovery) {
    return error
  }
  const { data } = error
  const chatOnly =
    typeof data === 'object' && data !== null && 'chatOnly' in data && data.chatOnly === true
  const nextSteps = chatOnly ? recovery.nextSteps.slice(0, 1) : recovery.nextSteps
  // The same class, so a refusal after effects is still never reported as effect-free.
  return afterEffects
    ? new AgentLaunchSurfaceRefusedAfterEffectsError(error.message, error.reason, {
        ...recovery,
        nextSteps
      })
    : new AgentLaunchSurfaceUnavailableError(error.message, error.reason, {
        ...recovery,
        nextSteps
      })
}
