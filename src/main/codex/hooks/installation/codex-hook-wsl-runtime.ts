import { win32 as pathWin32 } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { grantManagedCodexHookTrust } from '../../trust/grants/codex-hook-trust-grant'
import { runCodexHookFileTaskOffMain } from '../../trust/project-trust/codex-project-trust-worker-client'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import type {
  CodexWslRuntimeHookInstallPlan,
  WslCanonicalPathSettlement
} from './codex-wsl-hook-install-plan'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

/** True when touching the distro's `\\wsl.localhost` files now would start it (E9); a user act passes. */
export async function isWslHookDistroBlocked(distro: string): Promise<boolean> {
  return (await blockedWslDistroForPath('', distro)) !== null
}

/** A WSL home whose install was skipped because its distro is stopped; the relay installs later. */
export function skippedWslHookInstallStatus(runtimeHomePath: string): AgentHookInstallStatus {
  return {
    agent: 'codex',
    state: 'not_installed',
    configPath: pathWin32.join(runtimeHomePath, 'hooks.json'),
    managedHooksPresent: false,
    detail: 'The WSL distro is not running; Orca installs these hooks once it runs.'
  }
}

/**
 * Serialize clear/grant/fallback per file so concurrent pane launches cannot interleave trust writes.
 * Null: skipped, because the distro is stopped and its UNC files would start it.
 */
export function installManagedHooksIntoWslRuntime(
  plan: CodexWslRuntimeHookInstallPlan
): Promise<AgentHookInstallStatus | null> {
  return runExclusivelyForCodexTrustConfig(plan.tomlPath, () =>
    installManagedHooksIntoWslRuntimeExclusively(plan)
  )
}

async function installManagedHooksIntoWslRuntimeExclusively(
  plan: CodexWslRuntimeHookInstallPlan
): Promise<AgentHookInstallStatus | null> {
  // Checked inside the queue, right before the first UNC read: a stop while queued must skip.
  if (await isWslHookDistroBlocked(plan.wslDistro)) {
    return null
  }
  const grantPlan = await runCodexHookFileTaskOffMain({ kind: 'prepareWsl', plan })
  if ('state' in grantPlan) {
    return grantPlan
  }
  try {
    // Clean before RPC: host writes after verification can invalidate Codex's grant.
    await runCodexHookFileTaskOffMain({
      kind: 'pruneWslTrust',
      tomlPath: plan.tomlPath,
      keep: grantPlan.managedEntries
    })
    // Fallback restores computed trust if the session fails.
    const grant = await grantManagedCodexHookTrust(grantPlan, () =>
      runCodexHookFileTaskOffMain({ kind: 'clearBeforeGrant', plan: grantPlan })
    )
    // The distro may have stopped during the hash wait; the fallback write would start it again.
    // hooks.json is already written, so report the missing trust rather than a clean skip.
    if (grant.lane === 'fallback' && (await isWslHookDistroBlocked(plan.wslDistro))) {
      return {
        agent: 'codex',
        state: 'error',
        configPath: plan.configPath,
        managedHooksPresent: true,
        detail:
          'Hooks installed but trust is pending: the WSL distro stopped before Orca could write it. Orca writes it once the distro runs.'
      }
    }
    if (grant.lane === 'fallback') {
      // Upsert only Orca's entries to preserve user approvals not rebuilt here.
      await runCodexHookFileTaskOffMain({ kind: 'fallbackWslTrust', plan: grantPlan })
    }
  } catch (error) {
    return {
      agent: 'codex',
      state: 'error',
      configPath: plan.configPath,
      managedHooksPresent: true,
      detail: `Hooks installed but trust entries could not be written: ${error instanceof Error ? error.message : String(error)}. Run /hooks in Codex to approve.`
    }
  }

  return {
    agent: 'codex',
    state: 'installed',
    configPath: plan.configPath,
    managedHooksPresent: true,
    detail: null
  }
}

export function refreshWslRuntimeUserHooks(
  plan: CodexWslRuntimeHookInstallPlan
): Promise<AgentHookInstallStatus> {
  return runExclusivelyForCodexTrustConfig(plan.tomlPath, () =>
    runCodexHookFileTaskOffMain({ kind: 'refreshWsl', plan })
  )
}

// Transport failures preserve trust; confirmed absence revokes only without a successful install.
export function getWslHookReconciliationAction(args: {
  settlement: WslCanonicalPathSettlement
  isCurrentGeneration: boolean
  installedTrustConfigPath: string | null
  resolvedTrustConfigPath: string | null
  /** Whether this generation's primary install wrote trust. */
  installSucceeded: boolean
}): 'none' | 'remove' | 'reinstall' {
  if (!args.isCurrentGeneration) {
    return 'none'
  }
  if (args.settlement.status === 'missing') {
    // A successful trust write disproves a missing-home probe; preserve the launch's fresh grant.
    return args.installSucceeded ? 'none' : 'remove'
  }
  if (
    args.settlement.status !== 'resolved' ||
    !args.resolvedTrustConfigPath ||
    args.resolvedTrustConfigPath === args.installedTrustConfigPath
  ) {
    return 'none'
  }
  return 'reinstall'
}
