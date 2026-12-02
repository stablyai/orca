import {
  resolveHostCodexManagedHomeVerdict,
  ManagedCodexHomeTemporarilyUnavailableError
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { hasCustomCodexHomeOverrideForLaunch } from '../../configuration/homes/codex-real-home-path'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import {
  ensureCodexDaemonSocketGuard,
  syncSystemConfigIntoLegacySharedCodexHome
} from '../../configuration/settings/codex-config-mirror'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'
import { win32 as pathWin32 } from 'node:path'
import {
  prepareWslRuntimeHookInstall,
  refreshWslRuntimeUserHooks
} from '../installation/codex-hook-wsl-effects'
import type { CodexWslRuntimeHookInstallPlan } from '../installation/codex-wsl-hook-install-plan'
import {
  findLedgerGrant,
  removeSelfComputedTrustBeforeGrant,
  type CodexManagedTrustGrantPlan,
  type ExpectedManagedEntry
} from '../../trust/grants/codex-managed-trust-grant-plan'
import {
  writeCodexTrustGrantLedgerHome,
  type CodexTrustGrantBinaryStamp,
  type CodexTrustGrantLedgerHome
} from '../../trust/grants/codex-trust-grant-ledger'
import { readCodexTrustGrantLedgerHomeForReconciliation } from '../../trust/grants/codex-managed-trust-reconciliation'
import { removeStaleWslRuntimeManagedHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import { upsertHookTrustEntries, type CodexTrustEntry } from '../../trust/toml/config-toml-trust'
import { readCodexStateDbBackfillPendingState } from '../../history/index/codex-state-db'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { writeManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-write'
import type {
  CodexHookAnswer,
  CodexHookHashes
} from '../../trust/hooks/codex-hook-trust-derivation'
import { memoizeCodexHookAnswer } from '../../trust/hooks/codex-hook-trust-memo'
import {
  getInPlaceCodexHookHome,
  getManagedCodexHookHome,
  getRealHomeCodexHookHome,
  readStopgapOrcaHashes
} from '../../trust/hooks/codex-hook-orca-approvals'
import { getManagedScriptPath } from '../definitions/codex-hook-definition'
import { buildCodexHookCommand } from '../definitions/codex-hook-command-form'
import { getManagedScript } from '../definitions/codex-hook-script'
import { stripCodexManagedHooksFromHome } from '../installation/codex-hook-managed-strip'
import { cleanupLegacyManagedHookRepresentations } from './codex-hook-legacy-cleanup'
import { readCodexHookHomeStatus } from './codex-hook-status'
import {
  reconcileCodexHookEntriesPass,
  removeCodexHomeHookForOptOut
} from './codex-real-home-hook-install'

export type CodexHookHomeResolution = {
  account: { id: string; managedHomePath: string } | null
  managedAccountsRoot: string
  systemDefault: boolean
  launchEnv: NodeJS.ProcessEnv
}

export type CodexHookFileTask =
  | {
      kind: 'reconcile'
      homePath: string | null
      hashes: CodexHookHashes | null
      rememberedHashes: CodexHookHashes[]
      convertOlderForms: boolean
    }
  | { kind: 'optOut'; homePath: string | null; hashes: readonly CodexHookHashes[] }
  | { kind: 'stripManaged'; homePath: string; hashes: readonly CodexHookHashes[] }
  | { kind: 'prepareWsl' | 'refreshWsl'; plan: CodexWslRuntimeHookInstallPlan }
  | { kind: 'pruneWslTrust'; tomlPath: string; keep: readonly CodexTrustEntry[] }
  | { kind: 'clearBeforeGrant' | 'fallbackWslTrust'; plan: CodexManagedTrustGrantPlan }
  | { kind: 'writeGrantLedger'; homePath: string; ledger: CodexTrustGrantLedgerHome }
  | {
      kind: 'readWslGrant'
      plan: CodexManagedTrustGrantPlan
      expected: ExpectedManagedEntry[]
      stamp: CodexTrustGrantBinaryStamp | null
    }
  | { kind: 'legacyConfig'; homes: CodexSettingsPromotionHomes }
  | { kind: 'daemonGuard'; homePath: string }
  | { kind: 'resolveHome'; inputs: CodexHookHomeResolution }
  | { kind: 'legacyCleanup' }
  | { kind: 'writeScript' }
  | {
      kind: 'status'
      homePath: string | null
      answer: CodexHookAnswer | null
      rememberedHashes: CodexHookHashes[]
    }
  | { kind: 'stopgap'; homePath: string; rememberedHashes: CodexHookHashes[] }
  | {
      kind: 'memoize'
      codexPath: string
      fingerprint: string
      command: string
      answer: Exclude<CodexHookAnswer, { kind: 'pending' }>
    }

type CodexHookFileTaskResults = {
  reconcile: ReturnType<typeof reconcileCodexHookEntriesPass>
  optOut: ReturnType<typeof removeCodexHomeHookForOptOut>
  stripManaged: boolean
  prepareWsl: ReturnType<typeof prepareWslRuntimeHookInstall>
  refreshWsl: AgentHookInstallStatus
  pruneWslTrust: void
  clearBeforeGrant: void
  fallbackWslTrust: void
  writeGrantLedger: void
  readWslGrant: { entries: CodexTrustEntry[] | null; backfillPending: boolean }
  legacyConfig: void
  daemonGuard: void
  resolveHome: string | null
  legacyCleanup: void
  writeScript: void
  status: AgentHookInstallStatus
  stopgap: CodexHookHashes
  memoize: void
}

export type CodexHookFileTaskResult<
  Kind extends CodexHookFileTask['kind'] = CodexHookFileTask['kind']
> = {
  [Key in Kind]: { kind: Key; value: CodexHookFileTaskResults[Key] }
}[Kind]

export function runCodexHookFileTask(task: CodexHookFileTask): CodexHookFileTaskResult {
  switch (task.kind) {
    case 'reconcile': {
      const home =
        task.homePath === null ? getRealHomeCodexHookHome() : getInPlaceCodexHookHome(task.homePath)
      return {
        kind: task.kind,
        value: reconcileCodexHookEntriesPass(
          home,
          task,
          task.homePath === null,
          task.rememberedHashes
        )
      }
    }
    case 'optOut': {
      const home =
        task.homePath === null ? getRealHomeCodexHookHome() : getInPlaceCodexHookHome(task.homePath)
      return { kind: task.kind, value: removeCodexHomeHookForOptOut(task.hashes, home) }
    }
    case 'stripManaged':
      return { kind: task.kind, value: stripCodexManagedHooksFromHome(task.homePath, task.hashes) }
    case 'prepareWsl':
      return { kind: task.kind, value: prepareWslRuntimeHookInstall(task.plan) }
    case 'refreshWsl':
      return { kind: task.kind, value: refreshWslRuntimeUserHooks(task.plan) }
    case 'pruneWslTrust': {
      const ledger = readCodexTrustGrantLedgerHomeForReconciliation(
        pathWin32.dirname(task.tomlPath)
      )
      return {
        kind: task.kind,
        value: removeStaleWslRuntimeManagedHookTrustEntries(
          task.tomlPath,
          task.keep,
          ledger ? [ledger] : []
        )
      }
    }
    case 'clearBeforeGrant':
      return { kind: task.kind, value: removeSelfComputedTrustBeforeGrant(task.plan) }
    case 'fallbackWslTrust':
      return {
        kind: task.kind,
        value: upsertHookTrustEntries(task.plan.tomlPath, task.plan.managedEntries)
      }
    case 'writeGrantLedger':
      return { kind: task.kind, value: writeCodexTrustGrantLedgerHome(task.homePath, task.ledger) }
    case 'readWslGrant': {
      const entries = findLedgerGrant(task.plan, task.expected, task.stamp)
      return {
        kind: task.kind,
        value: {
          entries,
          backfillPending:
            entries === null &&
            readCodexStateDbBackfillPendingState(task.plan.runtimeHomePath) !== 'not-pending'
        }
      }
    }
    case 'legacyConfig':
      syncSystemConfigIntoLegacySharedCodexHome(task.homes)
      return { kind: task.kind, value: undefined }
    case 'daemonGuard':
      return { kind: task.kind, value: ensureCodexDaemonSocketGuard(task.homePath) }
    case 'resolveHome':
      return { kind: task.kind, value: resolveHookStatusHome(task.inputs) }
    case 'legacyCleanup':
      return { kind: task.kind, value: cleanupLegacyManagedHookRepresentations() }
    case 'writeScript':
      return {
        kind: task.kind,
        value: writeManagedScript(getManagedScriptPath(), getManagedScript())
      }
    case 'status':
      return {
        kind: task.kind,
        value: readCodexHookHomeStatus(task.homePath, task.answer, task.rememberedHashes)
      }
    case 'stopgap':
      return {
        kind: task.kind,
        value: readStopgapOrcaHashes(
          getManagedCodexHookHome(task.homePath),
          buildCodexHookCommand(getManagedScriptPath()),
          task.rememberedHashes
        )
      }
    case 'memoize':
      return {
        kind: task.kind,
        value: memoizeCodexHookAnswer(task.codexPath, task.fingerprint, task.command, task.answer)
      }
  }
}

function resolveHookStatusHome({
  account,
  managedAccountsRoot,
  systemDefault,
  launchEnv
}: CodexHookHomeResolution): string | null {
  if (account) {
    const verdict = resolveHostCodexManagedHomeVerdict({
      candidatePath: account.managedHomePath,
      managedAccountsRoot,
      systemCodexHomePath: getSystemCodexHomePath(),
      expectedAccountId: account.id
    })
    if (verdict.kind === 'owned') {
      return account.managedHomePath
    }
    if (verdict.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
  }
  return (account || systemDefault) && !hasCustomCodexHomeOverrideForLaunch(launchEnv)
    ? null
    : resolveOrcaManagedCodexHomePath()
}
