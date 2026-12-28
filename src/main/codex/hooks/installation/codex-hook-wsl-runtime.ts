import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { captureAgentHookLaunch } from '../../../agent-hooks/installation/agent-hook-launch-state'
import { win32 as pathWin32 } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-write'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { upsertHookTrustEntries, type CodexTrustEntry } from '../../trust/toml/config-toml-trust'
import {
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  buildCodexManagedHook,
  wrapReadablePosixHookCommand,
  writeCodexHooksJson
} from '../definitions/codex-hook-definition'
import { grantManagedCodexHookTrust } from '../../trust/grants/codex-hook-trust-grant'

import {
  type CodexManagedTrustGrantPlan,
  removeSelfComputedTrustBeforeGrant
} from '../../trust/grants/codex-managed-trust-grant-plan'
import { getManagedScript } from '../definitions/codex-hook-script'
import {
  removeStaleWslRuntimeManagedHookTrustEntries,
  removeWslRuntimeManagedHookTrustEntries
} from '../../trust/hooks/codex-hook-trust-cleanup'
import { readCodexTrustGrantLedgerHomeForReconciliation } from '../../trust/grants/codex-managed-trust-reconciliation'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import type {
  CodexWslRuntimeHookInstallPlan,
  WslCanonicalPathSettlement
} from './codex-wsl-hook-install-plan'
import { isAddableHooksFile } from '../reconciliation/codex-real-home-hooks-json'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

/** True when touching the distro's `\\wsl.localhost` files now would start it; a user act passes. */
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
 * A stopped distro or a revoked launch skips the write.
 */
export function installManagedHooksIntoWslRuntime(
  plan: CodexWslRuntimeHookInstallPlan,
  isCurrent = captureAgentHookLaunch('codex', true)
): Promise<AgentHookInstallStatus | null> {
  return runExclusivelyForCodexTrustConfig(plan.tomlPath, async () => {
    if (!isCurrent() || (await isWslHookDistroBlocked(plan.wslDistro)) || !isCurrent()) {
      return null
    }
    return installManagedHooksIntoWslRuntimeExclusively(plan)
  })
}

async function installManagedHooksIntoWslRuntimeExclusively(
  plan: CodexWslRuntimeHookInstallPlan
): Promise<AgentHookInstallStatus | null> {
  const { config, unparsable } = readHooksJsonWithRaw(plan.configPath)
  if (!config) {
    return hooksJsonErrorStatus(
      'codex',
      plan.configPath,
      'Could not parse Codex hooks.json',
      unparsable
    )
  }

  if (!isAddableHooksFile(config)) {
    console.warn(
      `[codex-hook-service] ${plan.configPath} has fields Codex rejects, so Orca shows no Codex status in ${plan.wslDistro} until they are removed`
    )
  }

  const isManagedCommand = createManagedCommandMatcher('codex-hook.sh')
  const command = wrapReadablePosixHookCommand(plan.commandScriptPath)
  const nextHooks = { ...config.hooks }
  const managedEvents = new Set<string>(CODEX_EVENTS)
  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (managedEvents.has(eventName) || !Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  const trustEntries: CodexTrustEntry[] = []
  for (const eventName of CODEX_EVENTS) {
    const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
    const cleaned = removeManagedCommands(current, isManagedCommand)
    const hook = buildCodexManagedHook(command, eventName)
    const definition: HookDefinition = { hooks: [hook] }
    nextHooks[eventName] = [definition, ...cleaned]
    trustEntries.push({
      sourcePath: plan.trustConfigPath,
      eventLabel: CODEX_EVENT_LABEL[eventName],
      groupIndex: 0,
      handlerIndex: 0,
      command,
      timeoutSec: hook.timeout,
      statusMessage: hook.statusMessage
    })
  }

  writeManagedScript(plan.scriptPath, getManagedScript('posix'))
  writeCodexHooksJson(plan.configPath, nextHooks, { otherFields: config })
  try {
    const runtimeHomePath = pathWin32.dirname(plan.tomlPath)
    // Save the old ledger before re-grant replaces proof of stale canonical-path key ownership.
    const previousLedgerHome = readCodexTrustGrantLedgerHomeForReconciliation(runtimeHomePath)
    // Clean before RPC: host writes after verification can invalidate Codex's grant.
    removeStaleWslRuntimeManagedHookTrustEntries(
      plan.tomlPath,
      trustEntries,
      previousLedgerHome ? [previousLedgerHome] : []
    )
    const grantPlan: CodexManagedTrustGrantPlan = {
      runtimeHomePath,
      tomlPath: plan.tomlPath,
      managedCommand: command,
      managedEntries: trustEntries,
      // Use the distro's Codex as hash authority, matching the pane's runtime.
      host: { kind: 'wsl', distro: plan.wslDistro, linuxRuntimeHome: plan.linuxRuntimeHome }
    }
    // Fallback restores computed trust if the session fails.
    const grant = await grantManagedCodexHookTrust(grantPlan, () =>
      removeSelfComputedTrustBeforeGrant(grantPlan)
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
      upsertHookTrustEntries(plan.tomlPath, trustEntries)
    }
  } catch (error) {
    const failure = errorStatus('codex', error)
    return {
      ...failure,
      configPath: failure.configPath || plan.tomlPath,
      managedHooksPresent: true,
      detail: `Hooks installed but trust entries could not be written: ${failure.detail}. Run /hooks in Codex to approve.`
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
): AgentHookInstallStatus {
  const { config, unparsable } = readHooksJsonWithRaw(plan.configPath)
  if (!config) {
    return hooksJsonErrorStatus(
      'codex',
      plan.configPath,
      'Could not parse Codex hooks.json',
      unparsable
    )
  }

  const isManagedCommand = createManagedCommandMatcher('codex-hook.sh')
  const nextHooks = { ...config.hooks }
  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }
  writeCodexHooksJson(plan.configPath, nextHooks, { otherFields: config })
  try {
    // Mount roots may have changed; clean earlier source paths while the ledger is still present.
    removeStaleWslRuntimeManagedHookTrustEntries(plan.tomlPath, [])
  } catch (error) {
    console.warn('[codex-hook-service] failed to clean stale WSL trust entries', error)
  }
  removeWslRuntimeManagedHookTrustEntries(plan)
  return {
    agent: 'codex',
    state: 'not_installed',
    configPath: plan.configPath,
    managedHooksPresent: false,
    detail: null
  }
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
