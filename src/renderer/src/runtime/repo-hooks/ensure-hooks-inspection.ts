import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getSetupTrustContent } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { OrcaHookTrustKind } from '../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { SetupHooksCreateSource } from '../../../../shared/worktree/setup-hooks-create-source'
import {
  checkRuntimeGroupHooks,
  checkRuntimeHooks,
  readRuntimeIssueCommand
} from '@/runtime/repo-hooks/runtime-hooks-client'
import type { AppState } from '@/store/types'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { findHookPolicyRepo, findHookRepo } from './hook-owner-resolution'
import {
  RUN_ANY,
  skipHookApproval,
  type HookTrustApproval,
  type HookTrustContext
} from './hook-script-confirmation'
import { getIssueCommandTrustContent, isUserOwnedIssueCommand } from './issue-command-trust-content'
import { getVmRecipeTrustContent } from './vm-recipe-trust-content'

function runsOnlyItsOwnSetup(repo: ReturnType<typeof findHookRepo>): boolean {
  const settings = repo?.hookSettings
  const policy = resolveHookCommandSourcePolicy(settings?.commandSourcePolicy, {
    hasLocalScript: Boolean(settings?.scripts?.setup?.trim())
  })
  return policy === 'local-only'
}

export async function readHookScriptContentForApproval(args: {
  state: AppState
  repoId: string
  scriptKind: OrcaHookTrustKind
  inspectedHostId: ExecutionHostId
  context: HookTrustContext
  groupId?: string
  createSource?: SetupHooksCreateSource
  preinspectedHooks?: OrcaHooks | null
  pairing?: { isCurrent: () => boolean }
}): Promise<
  | { ok: true; scriptContent: string; unreadable?: true }
  | { ok: false; approval: HookTrustApproval }
> {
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
    const host = parseExecutionHostId(args.inspectedHostId)
    // Only interactive creates send this window's script; automation runs and VM creates never do.
    const includeClientSetupSettings =
      args.context === 'workspace' &&
      args.scriptKind === 'setup' &&
      host?.kind === 'runtime' &&
      (await runtimeEnvironmentSupportsCapability(
        host.environmentId,
        WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY
      ))
    const repo = findHookPolicyRepo(
      args.state,
      args.repoId,
      args.scriptKind,
      args.inspectedHostId,
      includeClientSetupSettings
    )
    const localScript =
      args.scriptKind === 'setup' || args.scriptKind === 'archive'
        ? repo?.hookSettings?.scripts?.[args.scriptKind]?.trim()
        : undefined
    const sourcePolicy = resolveHookCommandSourcePolicy(repo?.hookSettings?.commandSourcePolicy, {
      hasLocalScript: Boolean(localScript)
    })
    if (args.scriptKind !== 'vmRecipe' && sourcePolicy === 'local-only') {
      const hostRepo = findHookRepo(args.state, args.repoId, args.inspectedHostId)
      return {
        ok: false,
        approval:
          includeClientSetupSettings && !runsOnlyItsOwnSetup(hostRepo)
            ? { ...RUN_ANY, needsClientScript: true }
            : RUN_ANY
      }
    }
    let yamlHooks: OrcaHooks | null
    let unreadable = false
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
      unreadable = result.unreadable === true
    }
    const yamlScripts: Partial<Record<OrcaHookTrustKind, string>> | undefined = yamlHooks?.scripts
    const scriptContent =
      args.scriptKind === 'setup'
        ? getSetupTrustContent(yamlHooks)
        : args.scriptKind === 'vmRecipe'
          ? getVmRecipeTrustContent(yamlHooks)
          : (yamlScripts?.[args.scriptKind] ?? '').trim()
    return { ok: true, scriptContent, ...(unreadable ? { unreadable: true } : {}) }
  } catch {
    return { ok: false, approval: skipHookApproval('inspection-failed') }
  }
}
