import { scopeHooksToRepoKind } from '#shared/folder-workspaces/folder-workspace-hooks'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationDispatchResult } from '#shared/automations/history/automation-run'
import type { Repo } from '#shared/repository/repo-types'
import { getSetupTrustContent } from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import {
  checkCreatedWorktreeSetupTrust,
  hashOrcaHookTrustContent,
  sharedSetupLacksApproval
} from '../../workspace-hooks/created-worktree-setup-trust'
import { readUnattendedSetupTrustContext } from '../../workspace-hooks/effective-hook-config'
import { loadHooksAsync } from '../../workspace-hooks/hooks'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import type { RuntimeCommands } from '../../runtime/construction/runtime-commands-contract'

/**
 * Report on the run when its new workspace's setup was skipped because the branch's setup differs
 * from what was approved for the automation or lacks host trust; nobody is there to see a prompt.
 */
export async function automationRunSetupSkip(
  runtime: {
    parts: {
      catalog: Pick<WorkspaceLookupsPart, 'listRepos' | 'showManagedWorktree'>
      commands: Pick<RuntimeCommands, 'getCommittedTrustedOrcaHooks'>
    }
  },
  automation: Pick<Automation, 'workspaceMode' | 'setupDecision' | 'setupTrustHash'>,
  repo: Repo,
  workspaceId: string
): Promise<Pick<AutomationDispatchResult, 'setupSkippedReason' | 'setupSkippedContent'>> {
  if (automation.workspaceMode !== 'new_per_run') {
    return {}
  }
  try {
    const worktree = await runtime.parts.catalog.showManagedWorktree(`id:${workspaceId}`)
    const yamlHooks = scopeHooksToRepoKind(repo, await loadHooksAsync(worktree.path))
    if (automation.setupTrustHash) {
      const mismatch = checkCreatedWorktreeSetupTrust(repo, yamlHooks, automation.setupDecision, {
        approvedSetupHash: automation.setupTrustHash
      })
      return mismatch ? { setupSkippedReason: 'setup-changed', setupSkippedContent: mismatch } : {}
    }
    if (
      automation.setupDecision === 'run' &&
      sharedSetupLacksApproval(
        repo,
        yamlHooks,
        automation.setupDecision,
        {},
        readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
      )
    ) {
      const scriptContent = getSetupTrustContent(yamlHooks)
      if (scriptContent) {
        return {
          setupSkippedReason: 'setup-changed',
          setupSkippedContent: {
            contentHash: hashOrcaHookTrustContent(scriptContent),
            scriptContent
          }
        }
      }
    }
    return {}
  } catch {
    // Reporting only; the run itself already started.
    return {}
  }
}
