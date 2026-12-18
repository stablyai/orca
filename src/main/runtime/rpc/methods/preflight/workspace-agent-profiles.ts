import { homedir } from 'node:os'
import type { z } from 'zod'
import type { PreflightAgentProfiles } from '../../../../../shared/rpc-contract/preflight/preflight-params'
import type { CodexManagedAccount } from '../../../../../shared/agent-accounts/managed-account-types'
import { resolveTuiAgentLaunchEnv } from '../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { isLegacyAgentSessionAccountHome } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  getSelectedCodexAccountIdForTarget,
  type CodexAccountSelectionSettings
} from '../../../../codex-accounts/account-management/runtime-selection'
import type { WslPreflightTarget } from '../../../../ipc/preflight/preflight-wsl-agent-detection'
import { listAgentProfiles } from '../../../../agent-profiles/list-agent-profiles'
import { listWslAgentProfiles } from '../../../../agent-profiles/list-wsl-agent-profiles'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import { guestCodexHomePath } from '../../../../wsl/orcad/wsl-orcad-account-env'
import type { RpcContext } from '../../core'
import { readOnWorkspaceAgentHost } from './installed-agents'

type WslCodexProfileSettings = CodexAccountSelectionSettings & {
  codexManagedAccounts?: readonly CodexManagedAccount[]
}

function wslCodexProfileHome(
  settings: WslCodexProfileSettings,
  launchEnv: Readonly<Record<string, string>>,
  wslTarget: WslPreflightTarget
): { home?: string; skip: boolean } {
  const configured = launchEnv.CODEX_HOME?.trim()
  if (configured) {
    return { home: configured, skip: false }
  }
  const accountId = getSelectedCodexAccountIdForTarget(settings, {
    runtime: 'wsl',
    wslDistro: wslTarget.distro ?? null
  })
  if (!accountId) {
    return { home: undefined, skip: false }
  }
  const account = settings.codexManagedAccounts?.find((entry) => entry.id === accountId)
  if (!account) {
    return { home: undefined, skip: false }
  }
  const distro = wslTarget.distro?.trim() || account.wslDistro?.trim() || ''
  const home =
    account.wslLinuxHomePath?.trim() ||
    (distro ? guestCodexHomePath(account.managedHomePath, distro) : null)
  return home ? { home, skip: false } : { home: undefined, skip: true }
}

export function readWorkspaceAgentProfiles(
  params: z.infer<typeof PreflightAgentProfiles>,
  ctx: RpcContext
) {
  return readOnWorkspaceAgentHost(
    ctx.runtime,
    params,
    { method: 'preflight.agentProfiles', agent: params.agent },
    async (host) => {
      if (host.kind === 'ssh') {
        throw new SshHostNotServedError(host.connectionId)
      }
      const settings = ctx.runtime.requireStore().getSettings()
      const launchEnv = resolveTuiAgentLaunchEnv(params.agent, settings)
      const wslTarget = getPreflightWslTarget(host.context)
      if (wslTarget) {
        const codexHome =
          params.agent === 'codex' ? wslCodexProfileHome(settings, launchEnv, wslTarget) : undefined
        if (codexHome?.skip) {
          return { profiles: [] }
        }
        return {
          profiles: await listWslAgentProfiles(wslTarget, params.agent, {
            hermesHome: launchEnv.HERMES_HOME,
            codexHome: codexHome?.home ?? launchEnv.CODEX_HOME,
            piConfigDir: launchEnv.PI_CONFIG_DIR
          })
        }
      }
      const env = { ...process.env, ...launchEnv }
      let codexHome: string | undefined
      if (params.agent === 'codex') {
        try {
          const home = await ctx.runtime.resolveStructuredAgentAccountHome('codex', 'catalog')
          if (isLegacyAgentSessionAccountHome(home)) {
            codexHome = home.path
          }
        } catch {
          // Unavailable account services leave the system Codex home's profiles.
        }
      }
      return {
        profiles: await listAgentProfiles(params.agent, {
          env,
          homeDir: homedir(),
          platform: process.platform,
          codexHome
        })
      }
    }
  )
}
