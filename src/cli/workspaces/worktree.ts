import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import { withFolderSetupSupportWarning } from './folder-setup-support-warning'
import { resolveCliSetupCreateFields } from './worktree-setup-approval'
import {
  withWorktreeSelectorRecovery,
  worktreeSetSelectorNextSteps
} from './worktree-selector-recovery'
import { cliCaller } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printHookWarning, printPreservedBranchWarning } from './worktree-removal-warnings'
import { requestWorktreeRemoval } from './worktree-removal-request'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { printWorktreeRemovalOutcome } from './worktree-removal-outcome'
import { removeIfFolderWorkspace, setIfFolderWorkspace } from './folder-workspace-mutations'
import { formatWorktreeList, formatWorktreeShow } from './workspace-format'
import { printResult } from '../output/command-result-output'
import { annotateOmittedHostScope } from '../hosts/omitted-host-scope-selectors'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import {
  getRequiredWorktreeSelector,
  resolveWorktreeCreateCwdContext,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { parseCliAgent, readCliAgentLaunch } from '../agents/agent-launch-request'
import { createWorktreeWithAgent } from './worktree-create-agent-launch'
import { memberResolutionError } from './worktree-create-capabilities'
import { printLineageSummary, printSetParentLine } from './worktree-lineage-summary'
import { resolveCreateParentFields, resolveSetParentFields } from './worktree-parent-fields'
import { runWorktreePs } from './worktree-ps'
import { callNamingParentEnvironment } from './worktree-parent-environment'
import { annotateShown } from './worktree-address-annotation'
import { refuseCurrentForRemoval } from './worktree-removal-current-refusal'
import { findCallerInRemovalTarget } from './worktree-removal-caller-in-target'
import {
  assertWorkspaceTargetFlagsCompatible,
  hasWorkspaceProjectTarget,
  getCreateRepoTarget
} from './worktree-project-target'
import {
  assertWorktreeParentFlagsCompatible,
  getEnvParentWorkspace,
  resolveCreateParentSelector
} from './worktree-create-parent-selector'
import { getOptionalLinearIssueLinkFlag } from './worktree-linear-issue-link'
import { getWorktreeReadFlags } from './worktree-unread-flag'
import { getReviewTargetLinkFlags } from './worktree-review-link-flags'
import {
  createWorktreeIdempotently,
  readWorktreeCreateRetryRequestFlag
} from './worktree-create-idempotency'
import { assertGitLabLinkFlagProjectsMatch } from './worktree-gitlab-link-context'
import {
  assertReferenceWritesSupported,
  getCreateReferenceInputs,
  resolveReferenceInputs
} from '../references/reference-input'

function getOptionalStartupAgent(flags: Map<string, string | boolean>): TuiAgent | undefined {
  const agent = getPresentStringFlag(flags, 'agent')
  if (agent === undefined) {
    const needsAgent = ['prompt', 'model', 'effort', 'surface', 'retry-launch'].find((name) =>
      flags.has(name)
    )
    if (needsAgent) {
      throw new RuntimeClientError('invalid_argument', `--${needsAgent} requires --agent`)
    }
    return undefined
  }
  return parseCliAgent(agent)
}

function getCheckoutPrNumber(
  flags: HandlerContext['flags'],
  linkedPR: number | null | undefined
): number | undefined {
  if (flags.get('checkout-pr') !== true) {
    return undefined
  }
  if (linkedPR == null) {
    throw new RuntimeClientError('invalid_argument', '--checkout-pr requires --pr <number>.')
  }
  if (flags.has('branch') || flags.has('base-branch')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--checkout-pr selects both the branch and its starting commit. Omit --branch and --base-branch.'
    )
  }
  // resolvePrBase cannot carry the host qualifier that disambiguates a project setup.
  if (hasWorkspaceProjectTarget(flags)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'For --checkout-pr, use --repo or run inside the target repository without project flags.'
    )
  }
  return linkedPR
}

async function resolvePrCheckout(client: HandlerContext['client'], repo: string, prNumber: number) {
  const { result } = await client.call('worktree.resolvePrBase', { repo, prNumber })
  if ('error' in result) {
    throw new RuntimeClientError('runtime_error', result.error)
  }
  const { baseBranch, branchNameOverride, compareBaseRef, pushTarget, headSha } = result
  // Never silently fall back to a default branch or approve setup against a moving ref.
  if (!normalizePRCheckHeadSha(headSha) || headSha !== baseBranch || !branchNameOverride?.trim()) {
    throw new RuntimeClientError(
      'invalid_runtime_response',
      `The host did not return a pinned head and branch for PR #${prNumber}. Update Orca on the host and retry.`
    )
  }
  return { baseBranch, branchNameOverride, compareBaseRef, pushTarget }
}

export const WORKTREE_HANDLERS: Record<string, CommandHandler> = {
  'worktree ps': runWorktreePs,
  'worktree list': async ({ flags, client, json }) => {
    const result = await client.call('worktree.list', {
      repo: getOptionalStringFlag(flags, 'repo'),
      limit: getOptionalPositiveIntegerFlag(flags, 'limit')
    })
    await annotateOmittedHostScope(result.result, client.environmentSelector)
    printResult(result, json, formatWorktreeList)
  },
  'worktree show': async ({ flags, client, cwd, json }) => {
    const result = await client.call('worktree.show', {
      worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client),
      matchFolderWorkspaces: true
    })
    printResult(await annotateShown(client, result), json, formatWorktreeShow)
  },
  'worktree current': async ({ client, cwd, json }) => {
    const result = await client.call('worktree.show', {
      worktree: await resolveCurrentWorktreeSelector(cwd, client, 'current')
    })
    printResult(await annotateShown(client, result), json, formatWorktreeShow)
  },
  'worktree create': async (context) => {
    const { flags, client, cwd, json, rawArgs } = context
    const referenceInputs = getCreateReferenceInputs(flags)
    assertWorktreeParentFlagsCompatible(flags)
    assertWorkspaceTargetFlagsCompatible(flags)
    const branchNameOverride = getPresentStringFlag(flags, 'branch')
    const baseBranch = getPresentNonBlankStringFlag(flags, 'base-branch')
    const reviewLinks = getReviewTargetLinkFlags(flags)
    const checkoutPr = getCheckoutPrNumber(flags, reviewLinks.linkedPR)
    const callerTerminalHandle = process.env.ORCA_TERMINAL_HANDLE || undefined
    const explicitParent = await resolveCreateParentSelector(flags, cwd, client)
    const explicitParentWorktree = explicitParent.parentWorktree
    const explicitParentWorkspace = explicitParent.parentWorkspace
    const startupAgent = getOptionalStartupAgent(flags)
    const retryRequestId = readWorktreeCreateRetryRequestFlag(flags, startupAgent !== undefined)
    // Read before any request, so a bad prompt, model or effort creates nothing.
    const agentLaunch = startupAgent
      ? readCliAgentLaunch(flags, startupAgent, { createsWorktree: true })
      : undefined
    const noParent = flags.get('no-parent') === true
    const inferParent = !explicitParentWorktree && !explicitParentWorkspace && !noParent
    const envParentWorkspace = inferParent ? getEnvParentWorkspace() : undefined
    let cwdContext: Awaited<ReturnType<typeof resolveWorktreeCreateCwdContext>> = {}
    const needsCwdRepoInference = !flags.has('repo') && !hasWorkspaceProjectTarget(flags)
    if (inferParent || needsCwdRepoInference) {
      try {
        // Cwd preserves parent/repo inference when agent shells lose ORCA_TERMINAL_HANDLE.
        cwdContext = await resolveWorktreeCreateCwdContext(
          cwd,
          client,
          needsCwdRepoInference,
          inferParent
        )
      } catch (error) {
        if (
          needsCwdRepoInference &&
          error instanceof RuntimeClientError &&
          /^(selector_ambiguous|runtime_(unavailable|timeout|access_denied))$/.test(error.code)
        ) {
          throw error
        }
        cwdContext = {}
      }
    }
    const linearIssueLink = getOptionalLinearIssueLinkFlag(flags, 'linear-issue')
    const activate = flags.get('activate') === true || flags.get('run-hooks') === true
    const name = getRequiredStringFlag(flags, 'name')
    const { selectedGitMemberIds, ...repoTarget } = cwdContext.repoId
      ? { repo: `id:${cwdContext.repoId}` }
      : await getCreateRepoTarget(flags, undefined, client, explicitParentWorkspace).catch(
          (error: unknown) => {
            throw memberResolutionError(error, flags, retryRequestId, agentLaunch?.operationId)
          }
        )
    if (checkoutPr !== undefined && !repoTarget.repo.startsWith('id:')) {
      // A name or path can resolve to a different repository while the PR head is fetched.
      const { result } = await client.call('repo.show', { repo: repoTarget.repo })
      repoTarget.repo = `id:${result.repo.id}`
    }
    await assertGitLabLinkFlagProjectsMatch(flags, client, repoTarget)
    const linkedItems = referenceInputs
      ? await resolveReferenceInputs(context, referenceInputs)
      : undefined
    if (linkedItems) {
      await assertReferenceWritesSupported(client)
    }
    const startPoint =
      checkoutPr === undefined
        ? { baseBranch, branchNameOverride }
        : await resolvePrCheckout(client, repoTarget.repo, checkoutPr)
    const create = {
      // Older hosts drop `repoHostId` and keep refusing an id on several hosts, as before.
      ...repoTarget,
      ...(selectedGitMemberIds ? { selectedGitMemberIds } : {}),
      name,
      displayName: name,
      displayNameKind: 'user',
      ...startPoint,
      ...reviewLinks,
      ...linearIssueLink,
      ...(linkedItems ? { linkedItems } : {}),
      comment: getOptionalStringFlag(flags, 'comment'),
      activate,
      // CLI activation targets its runtime's desktop, never unrelated paired viewers.
      ...(activate ? { navigation: 'host' as const } : {}),
      ...(await resolveCliSetupCreateFields(client, repoTarget, flags, startPoint.baseBranch)),
      ...(await resolveCreateParentFields(client, {
        explicitParent,
        inferredParent: envParentWorkspace,
        cwd,
        flags,
        cwdContext,
        callerTerminalHandle,
        noParent
      })),
      ...cliCaller(callerTerminalHandle, client.isRemote),
      // Always request CLI provenance, including hand-typed creates without a terminal handle.
      cliProvenanceRequest: callerTerminalHandle ? { callerTerminalHandle } : {}
    }
    if (agentLaunch) {
      await createWorktreeWithAgent({ client, flags, create, launch: agentLaunch, json, rawArgs })
      return
    }
    const result = await createWorktreeIdempotently({
      client,
      create,
      name,
      flags,
      rawArgs,
      retryRequestId
    })
    const created = {
      ...result,
      result: await withFolderSetupSupportWarning(client, result.result, create)
    }
    printHookWarning(created.result, json)
    printLineageSummary(created.result, json)
    printResult(created, json, formatWorktreeShow)
  },
  'worktree set': async ({ flags, client, cwd, json }) => {
    assertWorktreeParentFlagsCompatible(
      flags,
      'Choose either --parent-worktree or --no-parent, not both.'
    )
    const parentSelector = getOptionalStringFlag(flags, 'parent-worktree')
    const readFlags = getWorktreeReadFlags(flags)
    const reviewLinks = getReviewTargetLinkFlags(flags, { nullable: true })
    const linearIssueLink = getOptionalLinearIssueLinkFlag(flags, 'linear-issue', {
      allowNull: true
    })
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    if (await setIfFolderWorkspace(client, flags, worktree, json)) {
      return
    }
    await assertGitLabLinkFlagProjectsMatch(flags, client, { worktree })
    const parentFields = await resolveSetParentFields(flags, cwd, client)
    const pending = callNamingParentEnvironment(client, 'worktree.set', {
      worktree,
      displayName: getOptionalStringFlagAllowingEmpty(flags, 'display-name'),
      ...reviewLinks,
      ...linearIssueLink,
      // An explicit empty value clears the stored comment.
      comment: getOptionalStringFlagAllowingEmpty(flags, 'comment'),
      workspaceStatus: getOptionalStringFlag(flags, 'workspace-status'),
      ...readFlags,
      ...parentFields,
      noParent: flags.get('no-parent') === true
    })
    const result = await withWorktreeSelectorRecovery(
      pending,
      parentSelector && !parentFields.crossStoreParent
        ? worktreeSetSelectorNextSteps(worktree, parentSelector, flags)
        : []
    )
    if (!json) {
      for (const warning of result.result.warnings ?? []) {
        console.error(`warning: ${warning.message}`)
      }
      printSetParentLine(result.result.worktree, parentFields)
    }
    printResult(result, json, formatWorktreeShow)
  },
  'worktree rm': async ({ flags, client, cwd, json }) => {
    await refuseCurrentForRemoval(flags, cwd, client)
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    if (await removeIfFolderWorkspace(client, flags, worktree, json)) {
      return
    }
    const resolved = await client.call('worktree.show', {
      worktree
    })
    const hostId = resolved.result.worktree.hostId
    if (!hostId) {
      throw new RuntimeClientError(
        'worktree_host_unresolved',
        'Orca cannot tell which host owns this workspace. Refresh projects and try again.'
      )
    }
    if (flags.get('allow-failed-archive-hook') === true && flags.get('run-hooks') !== true) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--allow-failed-archive-hook waives a FAILED archive hook, but without --run-hooks no hook runs at all. Pass --run-hooks too, or drop the waiver.'
      )
    }
    const caller = await findCallerInRemovalTarget(client, resolved.result.worktree)
    const result = await requestWorktreeRemoval(
      client,
      {
        worktree,
        hostId,
        ...(caller ? { caller } : {}),
        force: flags.get('force') === true,
        deleteBranch: flags.get('delete-branch') === true,
        runHooks: flags.get('run-hooks') === true,
        // Archive failure waivers protect user data separately from --force's PTY-stop waiver.
        allowFailedArchiveHook: flags.get('allow-failed-archive-hook') === true
      },
      followUpServerFlag(flags)
    )
    printHookWarning(result.result, json)
    printPreservedBranchWarning(result.result, json)
    printWorktreeRemovalOutcome(result, json)
  }
}
