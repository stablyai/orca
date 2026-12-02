import { createManagedCommandMatcher } from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { restoreManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { readHooksJsonWithRawAsync } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { resolveTextWritePath } from '../../../filesystem/atomic-text-write-async'
import {
  editCodexHookTrust,
  readCodexHookTrustSnapshot
} from '../../trust/toml/config-toml-hook-trust-async'
import { removeHookTrustContent } from '../../trust/toml/config-toml-hook-trust-edit'
import { readHookTrustContent } from '../../trust/toml/config-toml-hook-trust-read'
import {
  getHookConfigFailure,
  type HookConfigFailure
} from '../../../agent-hooks/installation/configuration/hook-config-failure'
import {
  backupRealHomeHooksJsonOnce,
  HooksJsonChangedError,
  isAddableHooksFile,
  writeRealHomeHooksJson
} from './codex-real-home-hooks-json'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import { removeSystemManagedHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import {
  CODEX_EVENT_LABEL,
  type CodexManagedHookInstallMaterial,
  getCodexManagedHookInstallMaterial
} from '../definitions/codex-hook-definition'
import {
  type CodexHookHome,
  findStopgapOrcaHashes,
  getRealHomeCodexHookHome,
  isKnownOrcaHash,
  readKnownOrcaHashes
} from '../../trust/hooks/codex-hook-orca-approvals'
import { getOrcaUserDataPath } from '../../configuration/homes/codex-home-paths'
import { mutateRealHomeHooksPreservingUserTrust } from '../../trust/hooks/codex-user-hook-trust-moves'
import { sweepRealHomeCodexHook } from './codex-real-home-hook-sweep'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import {
  planRealHomeCodexHookEntries,
  type RealHomeCodexHookEntryPlan
} from './codex-real-home-hook-entry-plan'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import {
  missingCodexHookApprovals,
  writeCodexHookApprovalsBeforeEntries
} from '../../trust/hooks/codex-hook-approval-first-write'
import type { CodexHookTrustState } from '../../trust/toml/config-toml-trust'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  computeCodexTrustKey as computeTrustKey,
  normalizeCodexHookTrustLookupKey as normalizeHookTrustKeyForLookup,
  parseCodexTrustKey as parseTrustKey
} from '../../trust/identity/codex-trust-identity'

type ReconcileArgs = {
  /** Null uses existing or locally computed hashes until Codex answers. */
  hashes: CodexHookHashes | null
  isEnabled: () => boolean
  /** Convert older forms at startup/opt-in, never on launch. */
  convertOlderForms: boolean
}

type SettlePlan = Extract<RealHomeCodexHookEntryPlan, { kind: 'settle' }>

// Allow pruning, settlement and concurrent-save retries without looping indefinitely.
const MAX_PASSES = 4

/** Approve before writing entries; roll back approvals if the entry write fails. */
export async function reconcileRealHomeCodexHookEntries(
  args: ReconcileArgs
): Promise<HookConfigFailure | undefined> {
  return reconcileCodexHookEntriesInHome(await getRealHomeCodexHookHome(), args, {
    pristineBackup: true
  })
}

export async function reconcileCodexHookEntriesInHome(
  home: CodexHookHome,
  args: ReconcileArgs,
  options: { pristineBackup: boolean } = { pristineBackup: false }
): Promise<HookConfigFailure | undefined> {
  try {
    return await runExclusivelyForCodexTrustConfig(home.tomlPath, async () => {
      let conflict = false
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        if (!args.isEnabled()) {
          return
        }
        conflict = false
        try {
          if ((await reconcilePass(home, args, options.pristineBackup)) === 'settled') {
            if (!args.isEnabled()) {
              await removeRealHomeCodexHookForOptOut(
                args.hashes ? [args.hashes] : [],
                home,
                () => !args.isEnabled()
              )
            }
            return
          }
        } catch (error) {
          // Retry from the user's latest save.
          if (!(error instanceof HooksJsonChangedError)) {
            throw error
          }
          conflict = true
        }
      }
      if (conflict) {
        console.warn(`[codex-real-home-hooks] ${home.hooksJsonPath} kept changing`)
        return { configPath: home.hooksJsonPath, failureKind: 'race' }
      }
      throw new Error(`Orca entries in ${home.homePath} did not settle`)
    })
  } catch (error) {
    console.warn(
      `[codex-real-home-hooks] could not reconcile Orca entries in ${home.homePath}:`,
      error
    )
    return getHookConfigFailure(error) ?? { configPath: home.hooksJsonPath }
  }
}

// Settlement also covers homes that cannot accept Orca's entry.
async function reconcilePass(
  home: CodexHookHome,
  args: ReconcileArgs,
  pristineBackup: boolean
): Promise<'settled' | 'pruned'> {
  const { hooksJsonPath, tomlPath, keySourcePaths: sourcePaths } = home
  const hooksWritePath = await resolveTextWritePath(hooksJsonPath)
  // Guard the exact bytes parsed so a concurrent save cannot be overwritten.
  const { raw: previousRaw, config } = await readHooksJsonWithRawAsync(hooksJsonPath)
  if (!isAddableHooksFile(config)) {
    return 'settled'
  }
  const hooks = config.hooks ?? {}
  const material = getCodexManagedHookInstallMaterial()
  // Unlisted events lack a Codex hash and would wait for review.
  const listed = args.hashes
  const events = listed
    ? material.events.filter((eventName) => listed[CODEX_EVENT_LABEL[eventName]] !== undefined)
    : material.events
  const plan = planRealHomeCodexHookEntries({
    hooks,
    sourcePath: sourcePaths[0],
    material: { events, command: material.command },
    isOrcaCommand: createManagedCommandMatcher(getCodexManagedScriptFileName()),
    convertOlderForms: args.convertOlderForms
  })
  const writeHooks = async (nextHooks: Record<string, HookDefinition[]>): Promise<void> => {
    if (pristineBackup) {
      await backupRealHomeHooksJsonOnce(getOrcaUserDataPath(), previousRaw)
    }
    await writeRealHomeHooksJson(
      hooksJsonPath,
      { ...config, hooks: nextHooks },
      previousRaw,
      hooksWritePath
    )
  }
  if (plan.kind === 'prune') {
    // Move shifted user approvals before writing Orca approvals into their former slots.
    await mutateRealHomeHooksPreservingUserTrust({
      sourcePaths,
      tomlPath,
      beforeHooks: hooks,
      afterHooks: plan.hooks,
      writeHooks: () => writeHooks(plan.hooks)
    })
    return 'pruned'
  }

  const trust = await readCodexHookTrustSnapshot(tomlPath)
  const trustStates = trust.entries()
  const knownOrcaHashes = await readKnownOrcaHashes(home, material.command)
  // Preserve installed approvals while waiting for Codex to report hashes.
  const hashes =
    args.hashes ??
    findStopgapOrcaHashes({
      trustStates,
      hooks,
      keySourcePaths: sourcePaths,
      command: material.command,
      knownOrcaHashes
    })
  const approvals = sourcePaths.flatMap((keySource) =>
    plan.managedEntries.flatMap((entry) => {
      const trustedHash = hashes[entry.eventLabel]
      // Null means Codex runs this entry without requiring approval.
      return typeof trustedHash === 'string'
        ? [{ ...entry, sourcePath: keySource, trustedHash, enabled: true }]
        : []
    })
  )
  const findStale = (states: ReadonlyMap<string, CodexHookTrustState>): string[] =>
    findStaleOrcaApprovals(states, events, sourcePaths, knownOrcaHashes, plan)
  const changed = plan.changedLabels.size > 0
  if (
    !changed &&
    missingCodexHookApprovals(approvals, trust).length === 0 &&
    findStale(trustStates).length === 0
  ) {
    return 'settled'
  }

  await restoreManagedScript(material.scriptPath, material.script)
  await writeCodexHookApprovalsBeforeEntries(
    tomlPath,
    approvals,
    async () => {
      if (changed) {
        await writeHooks(plan.hooks)
      }
    },
    hooksJsonPath
  )
  try {
    // Re-read because approval writes and moves can reuse formerly stale keys.
    await editCodexHookTrust(tomlPath, 'skip', (content) =>
      removeHookTrustContent(content, findStale(readHookTrustContent(content)))
    )
  } catch (error) {
    // The installed entry remains valid; leftover approvals match no hook.
    console.warn('[codex-real-home-hooks] could not drop stale Orca approvals:', error)
  }
  return 'settled'
}

// Preserve held and untouched slots; stale approvals must carry a known Orca hash.
function findStaleOrcaApprovals(
  trustStates: ReadonlyMap<string, CodexHookTrustState>,
  events: CodexManagedHookInstallMaterial['events'],
  sourcePaths: readonly string[],
  knownOrcaHashes: readonly CodexHookHashes[],
  plan: SettlePlan
): string[] {
  const plannedLabels = new Set(events.map((eventName) => CODEX_EVENT_LABEL[eventName]))
  const held = new Set(
    sourcePaths.flatMap((sourcePath) =>
      plan.managedEntries.map((entry) =>
        normalizeHookTrustKeyForLookup(computeTrustKey({ ...entry, sourcePath }))
      )
    )
  )
  return [...trustStates].flatMap(([key, state]) => {
    const parts = parseTrustKey(key)
    return parts &&
      plannedLabels.has(parts.eventLabel) &&
      !plan.untouchedLabels.has(parts.eventLabel) &&
      !held.has(normalizeHookTrustKeyForLookup(key)) &&
      sourcePaths.some((sourcePath) => codexHookSourcePathsEqual(parts.sourcePath, sourcePath)) &&
      isKnownOrcaHash(knownOrcaHashes, parts.eventLabel, state.trustedHash)
      ? [key]
      : []
  })
}

/** Opt-out must move shifted user approvals when removing Orca entries. */
export async function removeRealHomeCodexHookForOptOut(
  codexHashes: readonly CodexHookHashes[],
  selectedHome?: CodexHookHome,
  shouldRemove: () => boolean = () => true
): Promise<'removed' | 'unavailable'> {
  try {
    const home = selectedHome ?? (await getRealHomeCodexHookHome())
    return await runExclusivelyForCodexTrustConfig(home.tomlPath, async () => {
      if (!shouldRemove()) {
        return 'unavailable'
      }
      const lane = await sweepRealHomeCodexHook(home)
      // Unreadable hooks may still need their approvals and ownership ledger; retry cleanup later.
      if (lane === 'removed') {
        // Codex hashes prove ownership even when the hook entry is already gone.
        await removeSystemManagedHookTrustEntries(
          home.homePath,
          home.keySourcePaths,
          codexHashes,
          home.tomlPath
        )
      }
      return lane
    })
  } catch (error) {
    console.warn('[codex-real-home-hooks] opt-out cleanup failed:', error)
    return 'unavailable'
  }
}
