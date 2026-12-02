import { win32 as pathWin32 } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-write'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { upsertHookTrustEntries, type CodexTrustEntry } from '../../trust/toml/config-toml-trust'
import '../../trust/identity/codex-trust-identity'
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
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { realpathSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { wslRuntimeHomePathsEqual } from '../../configuration/homes/managed-wsl-codex-home-registry'
import { sweepRealHomeCodexHook } from '../reconciliation/codex-real-home-hook-sweep'
import { isRegularCodexHookFileOrAbsent } from './codex-saved-account-hook-removal'
import { withOrcaHookPathOwnership } from '../../../agent-hooks/installation/commands/managed-hook-command-ownership'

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
 * Null: skipped because hooks are disabled or the distro is stopped.
 */
export function installManagedHooksIntoWslRuntime(
  plan: CodexWslRuntimeHookInstallPlan,
  isHooksEnabled: () => boolean
): Promise<AgentHookInstallStatus | null> {
  return runExclusivelyForCodexTrustConfig(plan.tomlPath, () =>
    installManagedHooksIntoWslRuntimeExclusively(plan, isHooksEnabled)
  )
}

async function installManagedHooksIntoWslRuntimeExclusively(
  plan: CodexWslRuntimeHookInstallPlan,
  isHooksEnabled: () => boolean
): Promise<AgentHookInstallStatus | null> {
  // Checked inside the queue, right before the first UNC read: a stop while queued must skip.
  if (!isHooksEnabled() || (await isWslHookDistroBlocked(plan.wslDistro)) || !isHooksEnabled()) {
    return null
  }
  const config = readHooksJson(plan.configPath)
  if (!config) {
    return {
      agent: 'codex',
      state: 'error',
      configPath: plan.configPath,
      managedHooksPresent: false,
      detail: 'Could not parse Codex hooks.json'
    }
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

  config.hooks = nextHooks
  writeManagedScript(plan.scriptPath, getManagedScript('posix'))
  writeCodexHooksJson(plan.configPath, nextHooks)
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
      if (!isHooksEnabled()) {
        return null
      }
      // Upsert only Orca's entries to preserve user approvals not rebuilt here.
      upsertHookTrustEntries(plan.tomlPath, trustEntries)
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
): AgentHookInstallStatus {
  const config = readHooksJson(plan.configPath)
  if (!config) {
    return {
      agent: 'codex',
      state: 'error',
      configPath: plan.configPath,
      managedHooksPresent: false,
      detail: 'Could not parse Codex hooks.json'
    }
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
  writeCodexHooksJson(plan.configPath, nextHooks)
  removeWslRuntimeManagedHookTrustEntries(plan)
  try {
    // Mount roots may have changed; cleanup must include earlier source paths.
    removeStaleWslRuntimeManagedHookTrustEntries(plan.tomlPath, [])
  } catch (error) {
    console.warn('[codex-hook-service] failed to clean stale WSL trust entries', error)
  }
  return {
    agent: 'codex',
    state: 'not_installed',
    configPath: plan.configPath,
    managedHooksPresent: false,
    detail: null
  }
}

export async function removeWslRuntimeCodexHooks(
  plan: CodexWslRuntimeHookInstallPlan,
  requireRunning: () => Promise<void>
): Promise<void> {
  await runExclusivelyForCodexTrustConfig(plan.tomlPath, async () => {
    await requireRunning()
    const homePath = pathWin32.dirname(plan.tomlPath)
    let resolved: string
    try {
      resolved = realpathSync(homePath)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      throw error
    }
    if (
      !wslRuntimeHomePathsEqual(resolved, homePath) ||
      !isRegularCodexHookFileOrAbsent(plan.configPath) ||
      !isRegularCodexHookFileOrAbsent(plan.tomlPath)
    ) {
      throw new Error('The Codex home or its hook configuration is redirected.')
    }
    const result = withOrcaHookPathOwnership(() =>
      sweepRealHomeCodexHook({
        homePath,
        hooksJsonPath: plan.configPath,
        tomlPath: plan.tomlPath,
        keySourcePaths: [plan.trustConfigPath]
      })
    )
    if (result === 'unavailable') {
      throw new Error('Could not read Codex hooks.json.')
    }
    removeStaleWslRuntimeManagedHookTrustEntries(plan.tomlPath, [])
    removeWslRuntimeManagedHookTrustEntries(plan)
  })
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
