import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { createManagedCommandMatcher } from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { writeHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-write'
import { readHooksJsonWithRaw } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { isCrashBlankedFileContent } from '../../../../shared/file-content/blank-file-content'
import { resolveHooksJsonWritePath } from '../../../agent-hooks/installation/configuration/hook-config-write-path'
import {
  assertHooksJsonGeneration,
  backupRealHomeHooksJsonOnce,
  HooksJsonChangedError,
  isAddableHooksFile,
  resolveRealHomeHooksBackupPath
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
  findMissingCodexHookApprovals,
  writeCodexHookApprovalsBeforeEntries
} from '../../trust/hooks/codex-hook-approval-first-write'
import {
  readHookTrustEntries,
  readHookTrustSnapshot,
  removeHookTrustEntries,
  type CodexHookTrustState
} from '../../trust/toml/config-toml-trust'
import {
  invalidateSettledCodexHookHome,
  isCodexHookHomeSettled,
  readSettledCodexHookHomeStamp,
  recordSettledCodexHookHomeIfUnchanged
} from './codex-real-home-settled-state'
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
export function reconcileRealHomeCodexHookEntries(args: ReconcileArgs) {
  return reconcileCodexHookEntriesInHome(getRealHomeCodexHookHome(), args, { pristineBackup: true })
}

export async function reconcileCodexHookEntriesInHome(
  home: CodexHookHome,
  args: ReconcileArgs,
  options: { pristineBackup: boolean } = { pristineBackup: false }
): Promise<AgentHookInstallStatus | void> {
  try {
    return await runExclusivelyForCodexTrustConfig(home.tomlPath, async () => {
      if (!args.isEnabled()) {
        return
      }
      const material = getCodexManagedHookInstallMaterial()
      const beforeStamp = await readSettledCodexHookHomeStamp(home, args.hashes, material)
      if (isCodexHookHomeSettled(home.tomlPath, beforeStamp, args.convertOlderForms)) {
        return
      }
      invalidateSettledCodexHookHome(home.tomlPath)
      let verifiedWrite = false
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        if (!args.isEnabled()) {
          return
        }
        const passStamp =
          pass === 0
            ? beforeStamp
            : await readSettledCodexHookHomeStamp(home, args.hashes, material)
        try {
          const outcome = await reconcilePass(home, args, options.pristineBackup, material)
          if (outcome === 'pruned') {
            continue
          }
          if (outcome === 'settled-written') {
            // Re-verify the written generation once in a no-write pass before caching it as settled.
            if (!verifiedWrite && pass + 1 < MAX_PASSES && args.isEnabled()) {
              verifiedWrite = true
              continue
            }
            return
          }
          if (outcome === 'settled-unchanged' && args.isEnabled()) {
            await recordSettledCodexHookHomeIfUnchanged(home, args, material, passStamp)
          }
          return
        } catch (error) {
          // Retry from the user's latest save.
          if (!(error instanceof HooksJsonChangedError)) {
            throw error
          }
        }
      }
      throw new Error(`Orca entries in ${home.homePath} did not settle`)
    })
  } catch (error) {
    console.warn(
      `[codex-real-home-hooks] could not reconcile Orca entries in ${home.homePath}:`,
      error
    )
    return errorStatus('codex', error)
  }
}

type ReconcilePassOutcome =
  | 'settled-unchanged'
  | 'settled-written'
  | 'settled-incomplete'
  | 'pruned'

// Settlement also covers homes that cannot accept Orca's entry.
async function reconcilePass(
  home: CodexHookHome,
  args: ReconcileArgs,
  pristineBackup: boolean,
  material: CodexManagedHookInstallMaterial
): Promise<ReconcilePassOutcome> {
  const { hooksJsonPath, tomlPath, keySourcePaths: sourcePaths } = home
  const hooksWritePath = resolveHooksJsonWritePath(hooksJsonPath)
  // Guard the exact bytes parsed so a concurrent save cannot be overwritten.
  const { raw: previousRaw, config } = readHooksJsonWithRaw(hooksJsonPath)
  // Unreadable hooks.json must not be cached as settled; transient I/O errors should retry.
  if (config === null && previousRaw === null) {
    return 'settled-incomplete'
  }
  if (!isAddableHooksFile(config)) {
    return 'settled-unchanged'
  }
  const hooks = config.hooks ?? {}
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
  const resolveBackupPath = (): Promise<string | null> =>
    pristineBackup && previousRaw !== null
      ? resolveRealHomeHooksBackupPath(getOrcaUserDataPath(), home.homePath)
      : Promise.resolve(null)
  const writeHooks = (
    nextHooks: Record<string, HookDefinition[]>,
    backupPath: string | null
  ): void => {
    if (backupPath !== null) {
      backupRealHomeHooksJsonOnce(backupPath, previousRaw)
    }
    assertHooksJsonGeneration(hooksJsonPath, hooksWritePath, previousRaw)
    writeHooksJson(hooksWritePath, { ...config, hooks: nextHooks }, { preserveMode: true })
  }
  if (plan.kind === 'prune') {
    const backupPath = await resolveBackupPath()
    // Move shifted user approvals before writing Orca approvals into their former slots.
    mutateRealHomeHooksPreservingUserTrust({
      sourcePaths,
      tomlPath,
      beforeHooks: hooks,
      afterHooks: plan.hooks,
      writeHooks: () => writeHooks(plan.hooks, backupPath)
    })
    return 'pruned'
  }

  const trustSnapshot = readHookTrustSnapshot(tomlPath)
  const trustStates = trustSnapshot.entries()
  const knownOrcaHashes = readKnownOrcaHashes(home, material.command)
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
  // A crash-blanked hooks.json was rebuilt from its .bak, so it differs from the disk even when nothing changed.
  const changed = plan.changedLabels.size > 0 || isCrashBlankedFileContent(previousRaw)
  if (
    !changed &&
    findMissingCodexHookApprovals(approvals, trustSnapshot).length === 0 &&
    findStale(trustStates).length === 0
  ) {
    return 'settled-unchanged'
  }

  const backupPath = changed ? await resolveBackupPath() : null
  writeManagedScript(material.scriptPath, material.script)
  writeCodexHookApprovalsBeforeEntries(
    tomlPath,
    approvals,
    () => {
      if (changed) {
        writeHooks(plan.hooks, backupPath)
      }
    },
    hooksJsonPath
  )
  try {
    // Re-read because approval writes and moves can reuse formerly stale keys.
    removeHookTrustEntries(tomlPath, findStale(readHookTrustEntries(tomlPath)))
  } catch (error) {
    // The installed entry remains valid; leftover approvals match no hook.
    console.warn('[codex-real-home-hooks] could not drop stale Orca approvals:', error)
    return 'settled-incomplete'
  }
  return 'settled-written'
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
  home: CodexHookHome = getRealHomeCodexHookHome()
): Promise<'removed' | 'unavailable' | AgentHookInstallStatus> {
  try {
    return await runExclusivelyForCodexTrustConfig(home.tomlPath, async () => {
      invalidateSettledCodexHookHome(home.tomlPath)
      const lane = sweepRealHomeCodexHook(home)
      // Unreadable hooks may still need their approvals and ownership ledger; retry cleanup later.
      if (lane === 'removed') {
        // Codex hashes prove ownership even when the hook entry is already gone.
        removeSystemManagedHookTrustEntries(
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
    return errorStatus('codex', error)
  }
}
