import { defineMethod } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  agentCommandOverrideDetectionOptions,
  type InstalledAgentDetectionOptions
} from '../../../../preflight/installed-agent-detection'
import { resolveQualifiedAgentDetectionHost } from './preflight-workspace-target'
import { listInstalledWorkspaceAgents } from './installed-agents'
import { runPreflightCheck } from '../../../../preflight/agent-detection'
import { detectRemoteWindowsTerminalCapabilities } from '../../../../preflight/preflight-remote-windows-terminal-capabilities'

import {
  assertAgentDetectionHostRunning,
  detectAgentsOnHost,
  refreshAgentsOnHost
} from '../../../../preflight/workspace-agent-detection'
import {
  PreflightAgentRefresh,
  PreflightAgentDetection,
  PreflightProjectAgentDetection,
  PreflightCheck,
  PreflightDetectRemoteAgents,
  PreflightDetectRemoteWindowsTerminalCapabilities,
  PreflightAgentModels
} from '../../../../../shared/rpc-contract/preflight/preflight-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** This host's command overrides, so a configured CLI outside PATH is listed like a detected one. */
export function hostDetectionOptions(
  runtime: OrcaRuntimeService
): InstalledAgentDetectionOptions | undefined {
  try {
    return agentCommandOverrideDetectionOptions(
      runtime.parts.host.requireStore().getSettings().agentCmdOverrides
    )
  } catch {
    // A runtime without its store still lists PATH-detected agents.
    return undefined
  }
}

export const PREFLIGHT_METHODS = [
  defineMethod({
    name: 'preflight.installedAgents',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PreflightAgentDetection,
    handler: (params, { runtime }): Promise<RpcResultByMethod['preflight.installedAgents']> =>
      listInstalledWorkspaceAgents(runtime, params)
  }),
  defineMethod({
    name: 'preflight.agentModels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PreflightAgentModels,
    handler: async (params, ctx): Promise<RpcResultByMethod['preflight.agentModels']> =>
      (await import('./workspace-agent-models')).readWorkspaceAgentModels(params, ctx)
  }),
  defineMethod({
    name: 'preflight.check',
    permission: 'workspace',
    share: 'not-shared',
    // Agent availability is a fact about the machine that spawns the process.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: PreflightCheck,
    handler: (params): Promise<RpcResultByMethod['preflight.check']> =>
      runPreflightCheck(params.force)
  }),
  defineMethod({
    name: 'preflight.detectAgents',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PreflightProjectAgentDetection,
    // Only the host knows the workspace's actual project runtime, including WSL.
    handler: async (params, { runtime }): Promise<RpcResultByMethod['preflight.detectAgents']> => {
      if (params.project) {
        // Only a workspace create the user started sends this; it boots the distro anyway.
        return runtime.parts.catalog.detectProjectLaunchContext(params.project.repo, undefined, {
          wakeWslDistro: true
        })
      }
      const host = await resolveQualifiedAgentDetectionHost(runtime, params)
      // A client's inventory read is background work: it must not start a stopped WSL distro.
      await assertAgentDetectionHostRunning(host, { askAgain: true })
      return detectAgentsOnHost(host, hostDetectionOptions(runtime))
    }
  }),
  defineMethod({
    name: 'preflight.detectRemoteAgents',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: PreflightDetectRemoteAgents,
    handler: async (params): Promise<RpcResultByMethod['preflight.detectRemoteAgents']> =>
      detectAgentsOnHost({ kind: 'ssh', connectionId: params.connectionId })
  }),
  defineMethod({
    name: 'preflight.detectRemoteWindowsTerminalCapabilities',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PreflightDetectRemoteWindowsTerminalCapabilities,
    handler: async (
      params
    ): Promise<RpcResultByMethod['preflight.detectRemoteWindowsTerminalCapabilities']> =>
      detectRemoteWindowsTerminalCapabilities(params)
  }),
  defineMethod({
    name: 'preflight.refreshAgents',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PreflightAgentRefresh,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['preflight.refreshAgents']> => {
      const host = await resolveQualifiedAgentDetectionHost(runtime, params)
      await assertAgentDetectionHostRunning(host, { askAgain: params.userInitiated === true })
      return refreshAgentsOnHost(host, hostDetectionOptions(runtime), params.userInitiated)
    }
  })
]
