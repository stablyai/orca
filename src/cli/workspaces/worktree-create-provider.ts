import type {
  ProviderWorktreeCreateResult,
  WorkspaceProviderTarget
} from '../../shared/worktree/creation/workspace-provider-target'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import { errorMessage } from '../../shared/errors/error-message'
import { MAX_EPHEMERAL_VM_RECIPE_TIMEOUT_SECONDS } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  type CliAgentLaunch
} from '../agents/agent-launch-request'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveWorktreeCreateCwdContext } from '../workspace-selection/workspace-selector'
import {
  createWorktreeIdempotently,
  readWorktreeCreateRetryRequestFlag
} from './worktree-create-idempotency'
import { formatWorktreeShow } from './workspace-format'

const providerFlags = new Set([
  'on',
  'repo',
  'name',
  'branch',
  'base-branch',
  'agent',
  'prompt',
  'model',
  'effort',
  'surface',
  'no-parent',
  'retry-request',
  'json'
])

// Allow the longest create and cleanup, plus the time to connect and set up the host.
const PROVIDER_CREATE_TIMEOUT_MS = 2 * MAX_EPHEMERAL_VM_RECIPE_TIMEOUT_SECONDS * 1_000 + 60 * 60_000

function formatProviderWorktree(value: ProviderWorktreeCreateResult): string {
  const { id, origin, checkoutMode } = value.host
  return [
    formatWorktreeShow(value),
    `host: ${id} (${origin.target}, ${checkoutMode})`,
    `environment: ${origin.runtimeId}`,
    ...(value.hostWarnings ?? []).map((warning) => `warning: ${warning}`)
  ].join('\n')
}

export async function createWorktreeOnProvider(
  { flags, client, cwd, json, rawArgs }: Parameters<CommandHandler>[0],
  target: WorkspaceProviderTarget,
  launch: CliAgentLaunch | undefined
): Promise<void> {
  if (client.isRemote || flags.has('environment') || flags.has('pairing-code')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Provider creates need the local Orca desktop, without --environment or --pairing-code.'
    )
  }
  for (const flag of flags.keys()) {
    if (!providerFlags.has(flag)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--${flag} is not supported with an --on provider target.`
      )
    }
  }
  const name = getRequiredStringFlag(flags, 'name')
  const retryRequestId = readWorktreeCreateRetryRequestFlag(flags, false)
  const branchNameOverride = getPresentNonBlankStringFlag(flags, 'branch')
  const baseBranch = getPresentNonBlankStringFlag(flags, 'base-branch')
  const explicitRepo = getPresentStringFlag(flags, 'repo')
  const repo =
    explicitRepo ?? (await resolveWorktreeCreateCwdContext(cwd, client, true, false)).repoId
  if (!repo) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --repo or run from an Orca-managed Git worktree.'
    )
  }
  const created = await createWorktreeIdempotently<ProviderWorktreeCreateResult>({
    client,
    name,
    flags,
    rawArgs,
    retryRequestId,
    timeoutMs: PROVIDER_CREATE_TIMEOUT_MS,
    create: {
      repo: explicitRepo ? repo : `id:${repo}`,
      name,
      target,
      branchNameOverride,
      baseBranch,
      createdWithAgent: launch?.agent,
      noParent: true,
      cliProvenanceRequest: {}
    }
  })
  if (!launch) {
    printResult(created, json, formatProviderWorktree)
    return
  }
  if (retryRequestId) {
    const warning = 'Recovered the workspace only. Check it for an agent before starting one.'
    const result = {
      ...created.result,
      hostWarnings: [...(created.result.hostWarnings ?? []), warning]
    }
    printResult({ ...created, result }, json, formatProviderWorktree)
    return
  }

  const worktree = `id:${created.result.worktree.id}`
  try {
    const host = parseExecutionHostId(created.result.host.id)
    if (host?.kind !== 'runtime') {
      throw new RuntimeClientError(
        'invalid_argument',
        'The created workspace has no paired host ID.'
      )
    }
    const environment = `id:${host.environmentId}`
    const remote = new RuntimeClient(client.userDataPath, 60_000, null, environment)
    const recoveryArgs = [
      'agent',
      'launch',
      '--agent',
      launch.agent,
      '--worktree',
      worktree,
      '--environment',
      environment
    ]
    for (const flag of ['model', 'effort', 'surface']) {
      const value = flags.get(flag)
      if (typeof value === 'string') {
        recoveryArgs.push(`--${flag}`, value)
      }
    }
    if (launch.prompt) {
      recoveryArgs.push('--prompt', launch.prompt.text)
    }
    const capabilities = await getAgentLaunchCapabilities(remote)
    if (!capabilities) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on the new environment to launch an agent.'
      )
    }
    const launched = await callAgentLaunch(
      remote,
      launch,
      { target: { kind: 'existing', worktree }, presentation: 'background' },
      capabilities,
      recoveryArgs
    )
    printResult(
      { ...created, result: { ...created.result, launch: launched.result } },
      json,
      (value) => `${formatProviderWorktree(value)}\n${formatAgentLaunch(value.launch)}`
    )
  } catch (error) {
    const cause = errorMessage(error)
    const data = error instanceof RuntimeClientError ? error.data : undefined
    const recovery = data && typeof data === 'object' ? data : {}
    throw new RuntimeClientError(
      'workspace_follow_up_failed',
      `Created workspace ${worktree} on ${created.result.host.id}, but agent launch failed: ${cause} Check that workspace before starting another agent.`,
      {
        result: created.result,
        ...('operationId' in recovery ? { operationId: recovery.operationId } : {}),
        ...('recoveryCommand' in recovery ? { recoveryCommand: recovery.recoveryCommand } : {}),
        ...('nextSteps' in recovery ? { nextSteps: recovery.nextSteps } : {})
      }
    )
  }
}
