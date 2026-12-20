import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  isRepoOnCatalogHost,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getSetupTrustContent } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import {
  approvedOrcaHookContentHashes,
  type OrcaHookTrustKind
} from '../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { SetupHooksCreateSource } from '../../../../shared/worktree/setup-hooks-create-source'
import {
  checkRuntimeGroupHooks,
  checkRuntimeHooks,
  readRuntimeIssueCommand
} from '@/runtime/repo-hooks/runtime-hooks-client'
import type { AppState } from '@/store/types'
import { findHookRepo } from './hook-owner-resolution'
import {
  RUN_ANY,
  skipHookApproval,
  type HookTrustApproval,
  type HookTrustContext
} from './hook-script-confirmation'
import { getIssueCommandTrustContent, isUserOwnedIssueCommand } from './issue-command-trust-content'
import { getVmRecipeTrustContent } from './vm-recipe-trust-content'

export function deferLocalSetupReview(args: {
  state: AppState
  hostId: ExecutionHostId
  createSource?: SetupHooksCreateSource
  scriptKind: OrcaHookTrustKind
  context: HookTrustContext
  review?: 'automation'
  hasGroup: boolean
  preinspectedHooks?: OrcaHooks | null
  repoId: string
}): HookTrustApproval | null {
  if (
    !args.createSource ||
    args.hostId !== 'local' ||
    isWebClientLocation() ||
    args.scriptKind !== 'setup' ||
    args.context !== 'workspace' ||
    args.review ||
    args.hasGroup ||
    args.preinspectedHooks !== undefined
  ) {
    return null
  }
  const owners = args.state.repos.filter((repo) => repo.id === args.repoId)
  if (owners.length !== 1 || !isRepoOnCatalogHost(owners[0]) || owners[0].kind === 'folder') {
    return null
  }
  const savedSetupHashes = approvedOrcaHookContentHashes(
    args.state.trustedOrcaHooks ?? {},
    args.repoId,
    'setup'
  )
  return savedSetupHashes.length > 0 ? { decision: 'run', reviewChangedSetup: true } : null
}

export async function readHookScriptContentForApproval(args: {
  state: AppState
  repoId: string
  scriptKind: OrcaHookTrustKind
  inspectedHostId: ExecutionHostId
  groupId?: string
  createSource?: SetupHooksCreateSource
  preinspectedHooks?: OrcaHooks | null
  pairing?: { isCurrent: () => boolean }
}): Promise<{ ok: true; scriptContent: string } | { ok: false; approval: HookTrustApproval }> {
  try {
    if (args.scriptKind === 'issueCommand') {
      const result = await readRuntimeIssueCommand(args.inspectedHostId, args.repoId, {
        wakeWslDistro: true
      })
      if (args.pairing && !args.pairing.isCurrent()) {
        return { ok: false, approval: skipHookApproval('inspection-failed') }
      }
      if (isUserOwnedIssueCommand(result) || result.source === 'none') {
        return { ok: false, approval: RUN_ANY }
      }
      if (result.status === 'error') {
        return { ok: false, approval: skipHookApproval('inspection-failed') }
      }
      return { ok: true, scriptContent: getIssueCommandTrustContent(result) }
    }
    const repo = findHookRepo(args.state, args.repoId, args.inspectedHostId)
    const localScript = repo?.hookSettings?.scripts?.[args.scriptKind]?.trim()
    const sourcePolicy = resolveHookCommandSourcePolicy(repo?.hookSettings?.commandSourcePolicy, {
      hasLocalScript: Boolean(localScript)
    })
    if (sourcePolicy === 'local-only') {
      return { ok: false, approval: RUN_ANY }
    }
    let yamlHooks: OrcaHooks | null
    if (args.preinspectedHooks !== undefined) {
      yamlHooks = args.preinspectedHooks
    } else {
      const options =
        args.scriptKind === 'setup' && args.createSource ? { createSource: args.createSource } : {}
      const result = args.groupId
        ? await checkRuntimeGroupHooks(args.inspectedHostId, args.groupId)
        : await checkRuntimeHooks(args.inspectedHostId, args.repoId, options)
      if ((args.pairing && !args.pairing.isCurrent()) || result.status === 'error') {
        return { ok: false, approval: skipHookApproval('inspection-failed') }
      }
      yamlHooks = (result.hooks as OrcaHooks | null) ?? null
    }
    const scriptContent =
      args.scriptKind === 'setup'
        ? getSetupTrustContent(yamlHooks)
        : args.scriptKind === 'vmRecipe'
          ? getVmRecipeTrustContent(yamlHooks)
          : (yamlHooks?.scripts?.[args.scriptKind] ?? '').trim()
    return { ok: true, scriptContent }
  } catch {
    return { ok: false, approval: skipHookApproval('inspection-failed') }
  }
}
