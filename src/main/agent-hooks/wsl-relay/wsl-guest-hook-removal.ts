import { win32 } from 'node:path'
import {
  isAgentHookTarget,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { WSL_AGENT_HOOK_REMOVAL_HELPER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { readWslCodexRemovalHomes } from '../../codex-accounts/managed-homes/wsl-codex-managed-home-ownership'
import { runCodexHookRemovalOnTrustWorker } from '../../codex/trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { createCodexWslRuntimeHookInstallPlan } from '../../codex/hooks/installation/codex-wsl-hook-install-plan'
import {
  readConfirmedRunningWslDistros,
  readWslDistroRunningState
} from '../../wsl/discovery/wsl-background-distro-gate'
import { runWslGuestNodeHelper } from '../../wsl/execution/wsl-guest-node-helper'
import { runWslGuestHookRemoval } from './wsl-guest-hook-writers'

type SavedWslHome = { linuxPath: string; accountId: string }

function groupSavedWslHomes(accounts: readonly CodexManagedAccount[]): Map<string, SavedWslHome[]> {
  const byDistro = new Map<string, SavedWslHome[]>()
  for (const account of accounts) {
    const path =
      parseWslUncPath(account.managedHomePath) ??
      (account.managedHomeRuntime === 'wsl' && account.wslDistro && account.wslLinuxHomePath
        ? { distro: account.wslDistro, linuxPath: account.wslLinuxHomePath }
        : null)
    if (path) {
      const key = path.distro.toLowerCase()
      const homes = byDistro.get(key) ?? []
      homes.push({ linuxPath: path.linuxPath, accountId: account.id })
      byDistro.set(key, homes)
    }
  }
  return byDistro
}

async function removeCodexHooksInDistro(
  distro: string,
  accounts: readonly SavedWslHome[],
  requireRunning: () => Promise<void>,
  shouldRemove: () => boolean
): Promise<void> {
  const { guestHome, savedHomes, failed } = await readWslCodexRemovalHomes(
    distro,
    accounts,
    requireRunning
  )
  const homes = [
    win32.join(guestHome, '.codex'),
    win32.join(guestHome, '.local', 'share', 'orca', 'codex-runtime-home', 'home'),
    ...savedHomes
  ]
  const failures: unknown[] = failed ? [new Error('Some saved homes failed ownership checks.')] : []
  for (const home of new Set(homes)) {
    if (!shouldRemove()) {
      return
    }
    try {
      // The cleanup never needs a background canonical-path probe for an absent home.
      const plan = createCodexWslRuntimeHookInstallPlan(
        home,
        { runtime: 'wsl', wslDistro: distro },
        (_distro, linuxPath) => linuxPath
      )
      if (plan) {
        await runExclusivelyForCodexTrustConfig(plan.tomlPath, async () => {
          if (shouldRemove()) {
            await runCodexHookRemovalOnTrustWorker({ mode: 'removeWslHome', plan })
          }
        })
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
  accounts: readonly CodexManagedAccount[],
  shouldRemove: (agent: AgentHookTarget) => boolean = () => true
): Promise<Set<AgentHookTarget>> {
  const selected = [...new Set(agents)].filter(shouldRemove)
  if (process.platform !== 'win32' || selected.length === 0) {
    return new Set()
  }
  return runWslGuestHookRemoval(selected, () =>
    removeHooksInRunningDistros(selected.filter(shouldRemove), accounts, shouldRemove)
  )
}

async function removeHooksInRunningDistros(
  agents: readonly AgentHookTarget[],
  accounts: readonly CodexManagedAccount[],
  shouldRemove: (agent: AgentHookTarget) => boolean
): Promise<Set<AgentHookTarget>> {
  const failed = new Set<AgentHookTarget>()
  if (!agents.length) {
    return failed
  }
  const running = await readConfirmedRunningWslDistros({ startedAfter: performance.now() })
  if (running.status === 'unavailable') {
    return new Set(agents.filter(shouldRemove))
  }
  const otherAgents = agents.filter((agent) => agent !== 'codex')
  const codexHomes = agents.includes('codex') ? groupSavedWslHomes(accounts) : null
  for (const distro of running.distros) {
    const requireRunning = async (): Promise<void> => {
      const state = await readWslDistroRunningState(distro, { startedAfter: performance.now() })
      if (state !== 'running') {
        throw new Error(`WSL distro ${distro} is no longer confirmed running.`)
      }
    }
    if (codexHomes && shouldRemove('codex')) {
      try {
        await removeCodexHooksInDistro(
          distro,
          codexHomes.get(distro.toLowerCase()) ?? [],
          requireRunning,
          () => shouldRemove('codex')
        )
      } catch (error) {
        failed.add('codex')
        console.warn('[agent-hooks] Could not remove WSL Codex hooks:', error)
      }
    }
    const guestAgents = otherAgents.filter(shouldRemove)
    if (guestAgents.length) {
      try {
        const stdout = await runWslGuestNodeHelper({
          distro,
          helperFilename: WSL_AGENT_HOOK_REMOVAL_HELPER_FILENAME,
          helperLabel: 'agent hook removal',
          helperArgs: guestAgents,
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
        for (const agent of guestAgents) {
          failed.add(agent)
        }
        console.warn('[agent-hooks] Could not remove WSL guest hooks:', error)
      }
    }
  }
  return failed
}
