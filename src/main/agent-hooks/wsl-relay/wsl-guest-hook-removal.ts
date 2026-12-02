import { win32 } from 'node:path'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { parseWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { WSL_AGENT_HOOK_REMOVAL_HELPER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { CodexManagedHomePath } from '../../codex-accounts/managed-homes/codex-managed-home-path'
import { runCodexHookRemovalOnTrustWorker } from '../../codex/trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { createCodexWslRuntimeHookInstallPlan } from '../../codex/hooks/installation/codex-wsl-hook-install-plan'
import { readConfirmedRunningWslDistros } from '../../wsl/discovery/wsl-background-distro-gate'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { wslHomeUnlessStopped } from '../../wsl/discovery/wsl-home-unless-stopped'
import { runWslGuestNodeHelper } from '../../wsl/execution/wsl-guest-node-helper'
import { getLoadedWslHookRelayManager } from './lazy-wsl-hook-relay'

async function removeCodexHooksInDistro(
  distro: string,
  accounts: readonly CodexManagedAccount[],
  requireRunning: () => Promise<void>
): Promise<void> {
  await requireRunning()
  const guestHome = await wslHomeUnlessStopped(distro)
  if (!guestHome) {
    throw new Error('Could not find the WSL home directory.')
  }
  const homes = [
    win32.join(guestHome, '.codex'),
    win32.join(guestHome, '.local', 'share', 'orca', 'codex-runtime-home', 'home')
  ]
  const accountPath = new CodexManagedHomePath()
  const failures: unknown[] = []
  for (const account of accounts) {
    const wsl = parseWslUncPath(account.managedHomePath)
    const path =
      wsl ??
      (account.managedHomeRuntime === 'wsl' && account.wslDistro && account.wslLinuxHomePath
        ? { distro: account.wslDistro, linuxPath: account.wslLinuxHomePath }
        : null)
    if (!path || path.distro.toLowerCase() !== distro.toLowerCase()) {
      continue
    }
    try {
      await requireRunning()
      homes.push(await accountPath.assert(toWindowsWslPath(path.linuxPath, distro), account.id))
    } catch (error) {
      failures.push(error)
    }
  }
  for (const home of new Set(homes)) {
    try {
      // The cleanup never needs a background canonical-path probe for an absent home.
      const plan = createCodexWslRuntimeHookInstallPlan(
        home,
        { runtime: 'wsl', wslDistro: distro },
        (_distro, linuxPath) => linuxPath
      )
      if (plan) {
        await runExclusivelyForCodexTrustConfig(plan.tomlPath, () =>
          runCodexHookRemovalOnTrustWorker({ mode: 'removeWslHome', plan })
        )
      }
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, `Could not clean every Codex home in ${distro}.`)
  }
}

export async function removeRunningWslGuestHooks(
  agents: readonly AgentHookTarget[],
  accounts: readonly CodexManagedAccount[]
): Promise<Set<AgentHookTarget>> {
  const failed = new Set<AgentHookTarget>()
  if (process.platform !== 'win32' || !agents.length) {
    return failed
  }
  // An installer already writing must finish before the remover edits the same files.
  await getLoadedWslHookRelayManager()?.waitForGuestHookInstalls()
  const running = await readConfirmedRunningWslDistros()
  if (running.status === 'unavailable') {
    return new Set(agents)
  }
  const otherAgents = agents.filter((agent) => agent !== 'codex')
  for (const distro of running.distros) {
    const requireRunning = async (): Promise<void> => {
      if (await blockedWslDistroForExec(distro)) {
        throw new Error(`The WSL distro ${distro} stopped before hook removal completed.`)
      }
    }
    if (agents.includes('codex')) {
      try {
        await removeCodexHooksInDistro(distro, accounts, requireRunning)
      } catch (error) {
        failed.add('codex')
        console.warn('[agent-hooks] Could not remove WSL Codex hooks:', error)
      }
    }
    if (otherAgents.length) {
      try {
        const stdout = await runWslGuestNodeHelper({
          distro,
          helperFilename: WSL_AGENT_HOOK_REMOVAL_HELPER_FILENAME,
          helperLabel: 'agent hook removal',
          helperArgs: otherAgents,
          requireRunning,
          useExistingRuntime: true,
          timeoutMs: 15_000
        })
        const result: unknown = JSON.parse(stdout)
        if (!Array.isArray(result) || !result.every(isAgentHookTarget)) {
          throw new Error('Invalid WSL hook removal result.')
        }
        for (const agent of result) {
          failed.add(agent)
        }
      } catch (error) {
        for (const agent of otherAgents) {
          failed.add(agent)
        }
        console.warn('[agent-hooks] Could not remove WSL guest hooks:', error)
      }
    }
  }
  return failed
}
