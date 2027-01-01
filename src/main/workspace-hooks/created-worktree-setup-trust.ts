import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getCommittedRepoTrustedOrcaHooks } from '../runtime/client/mutate-trusted-orca-hooks'
import { createHash } from 'node:crypto'
import { resolveHookCommandSourcePolicy } from '#shared/workspace-setup/hooks/hook-command-source-policy'
import { getSetupTrustContent } from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import {
  approvedOrcaHookContentHashes,
  canUseRepoWideTrust
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import {
  ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR,
  ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR
} from '#shared/worktree/removal/archive-hook-removal-gate'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type {
  CreateWorktreeResult,
  SetupDecision,
  SetupTrustMismatch
} from '#shared/worktree/create-types'
import type { ApprovedSetupHashes } from '#shared/worktree/creation/approved-setup-hashes'
import type { WorktreeDefaultTabsLaunch } from '#shared/worktree/creation/launch-types'
import { shouldRunSetupForCreate, type UnattendedSetupTrustContext } from './effective-hook-config'

/** Same digest as the renderer's hashOrcaHookScript, so host and prompt hashes compare. */
export function hashOrcaHookTrustContent(content: string): string {
  return createHash('sha256').update(content.trim()).digest('hex')
}

/**
 * Compare the created worktree's shared setup commands with what the client approved.
 * Undefined means run as decided: no approval was sent (older client), nothing shared would run, or it matches.
 */
export function checkCreatedWorktreeSetupTrust(
  repo: WorkspaceHookOwner,
  createdYamlHooks: OrcaHooks | null,
  decision: SetupDecision | undefined,
  approved: ApprovedSetupHashes
): SetupTrustMismatch | undefined {
  const { approvedSetupHash, approvedSetupHashes } = approved
  if (approvedSetupHash === undefined && approvedSetupHashes === undefined) {
    return undefined
  }
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  const scriptContent = getSetupTrustContent(createdYamlHooks)
  if (policy === 'local-only' || !scriptContent || !wouldRunSetup(repo, decision)) {
    return undefined
  }
  const contentHash = hashOrcaHookTrustContent(scriptContent)
  const matches = contentHash === approvedSetupHash || approvedSetupHashes?.includes(contentHash)
  return matches ? undefined : { contentHash, scriptContent }
}

/**
 * When a caller omits approval hashes (CLI, unarchive, older clients, or unpinned run),
 * shared orca.yaml commands may run only when the host has committed trust for this repo or content.
 */
export function sharedSetupLacksApproval(
  repo: WorkspaceHookOwner,
  createdYamlHooks: OrcaHooks | null,
  decision: SetupDecision | undefined,
  approved: ApprovedSetupHashes,
  trust?: UnattendedSetupTrustContext
): boolean {
  if (approved.approvedSetupHash !== undefined || approved.approvedSetupHashes !== undefined) {
    return false
  }
  if (!wouldRunSetup(repo, decision)) {
    return false
  }
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  const scriptContent = getSetupTrustContent(createdYamlHooks)
  if (policy === 'local-only' || !scriptContent) {
    return false
  }
  const trustedHooks = trust?.trustedOrcaHooks
  if (trustedHooks) {
    if (canUseRepoWideTrust(trustedHooks, trust?.repos ?? [repo], repo.id)) {
      return false
    }
    const contentHash = hashOrcaHookTrustContent(scriptContent)
    if (approvedOrcaHookContentHashes(trustedHooks, repo.id, 'setup').includes(contentHash)) {
      return false
    }
  }
  return true
}

export function resolveUnattendedArchiveHook(
  repo: WorkspaceHookOwner,
  file: { hooks: OrcaHooks | null; unreadable?: true },
  store: Pick<RuntimeStore, 'getRawUI' | 'getRepoRegistrations'>
) {
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.archive?.trim())
  })
  if (policy === 'local-only') {
    return
  }
  const script = file.hooks?.scripts.archive?.trim()
  if (file.unreadable || !script) {
    return file.unreadable ? 'unreadable' : undefined
  }
  try {
    const trust = getCommittedRepoTrustedOrcaHooks(store, repo.id)
    if (
      trust[repo.id]?.all &&
      canUseRepoWideTrust(trust, store.getRepoRegistrations(repo.id), repo.id)
    ) {
      return
    }
    const hashes = approvedOrcaHookContentHashes(trust, repo.id, 'archive')
    if (hashes.includes(hashOrcaHookTrustContent(script))) {
      return
    }
    return hashes.length ? 'changed-since-approval' : 'not-approved'
  } catch {
    return 'not-approved'
  }
}

/** Throws when the shared archive script about to run is not the one approved; no hash means no client compared it. */
export function assertApprovedArchiveScript(
  repo: WorkspaceHookOwner,
  file: { hooks: OrcaHooks | null; unreadable?: true },
  approvedArchiveHash: string | undefined
): void {
  const script = file.hooks?.scripts.archive?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.archive?.trim())
  })
  if (approvedArchiveHash === undefined || policy === 'local-only') {
    return
  }
  // The window sends the empty hash when it found no script; refusing that would refuse every retry.
  if (file.unreadable && approvedArchiveHash !== hashOrcaHookTrustContent('')) {
    throw new Error(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)
  }
  if (script && hashOrcaHookTrustContent(script) !== approvedArchiveHash) {
    throw new Error(ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR)
  }
}

/** True when the host skipped setup or command tabs on a created worktree due to trust checks. */
export function wasCreatedWorktreeSetupSkipped(
  result: Pick<CreateWorktreeResult, 'setupTrustMismatch' | 'setupReceipt'>
): boolean {
  return Boolean(
    result.setupTrustMismatch ||
    result.setupReceipt?.state === 'skipped' ||
    result.setupReceipt?.unapprovedSharedSetupSkipped
  )
}

function wouldRunSetup(repo: WorkspaceHookOwner, decision: SetupDecision | undefined): boolean {
  try {
    return shouldRunSetupForCreate(repo, decision)
  } catch {
    return false
  }
}

type DefaultTabsLaunch = WorktreeDefaultTabsLaunch | undefined

/** A skipped create opens only the command-less default tabs; an approved run adds the rest. */
export function defaultTabsWithoutCommands(defaultTabs: DefaultTabsLaunch): DefaultTabsLaunch {
  return filterDefaultTabs(defaultTabs, false)
}

export function defaultTabsWithCommands(defaultTabs: DefaultTabsLaunch): DefaultTabsLaunch {
  return filterDefaultTabs(defaultTabs, true)
}

function filterDefaultTabs(
  defaultTabs: DefaultTabsLaunch,
  withCommand: boolean
): DefaultTabsLaunch {
  const tabs = (defaultTabs?.tabs ?? []).filter(
    (tab) => Boolean(tab.command?.trim()) === withCommand
  )
  return defaultTabs && tabs.length > 0 ? { ...defaultTabs, tabs } : undefined
}
