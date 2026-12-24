import {
  parseWorkspaceTarget,
  type ProviderWorktreeCreateResult,
  type WorkspaceProviderTarget
} from '../../shared/worktree/creation/workspace-provider-target'
import { WORKSPACE_PROVIDER_CREATE_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { MAX_EPHEMERAL_VM_RECIPE_TIMEOUT_SECONDS } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
import { formatWorktreeShow } from './workspace-format'

export function readWorktreeCreateOn(
  flags: Map<string, string | boolean>
): WorkspaceProviderTarget | undefined {
  if (!flags.has('on')) {
    return undefined
  }
  const raw = getRequiredStringFlag(flags, 'on')
  let target: ReturnType<typeof parseWorkspaceTarget>
  try {
    target = parseWorkspaceTarget(raw)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : String(error)
    )
  }
  if (typeof target !== 'string') {
    return target
  }
  if (flags.has('repo') || (flags.has('host') && flags.get('host') !== target)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --project with --on to select an existing host, or pass --repo by itself.'
    )
  }
  flags.set('host', target)
  flags.delete('on')
  return undefined
}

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
  { flags, client, cwd, json }: Parameters<CommandHandler>[0],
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
  const branchNameOverride = getPresentNonBlankStringFlag(flags, 'branch')
  const baseBranch = getPresentNonBlankStringFlag(flags, 'base-branch')
  const status = await client.call<RuntimeStatus>('status.get')
  // An older host strips unknown create params; never let it turn this into a local worktree.
  if (
    !status.result.capabilities?.includes(WORKSPACE_PROVIDER_CREATE_CAPABILITY) ||
    !status.result.runtimeId
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca runtime does not support provider creates. Start a compatible Orca desktop.'
    )
  }
  const explicitRepo = getPresentStringFlag(flags, 'repo')
  const repo =
    explicitRepo ?? (await resolveWorktreeCreateCwdContext(cwd, client, true, false)).repoId
  if (!repo) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --repo or run from an Orca-managed Git worktree.'
    )
  }
  const created = await client.call<ProviderWorktreeCreateResult>(
    'worktree.create',
    {
      repo: explicitRepo ? repo : `id:${repo}`,
      name,
      target,
      branchNameOverride,
      baseBranch,
      createdWithAgent: launch?.agent,
      noParent: true,
      cliProvenanceRequest: {}
    },
    { preflightRuntimeId: status.result.runtimeId, timeoutMs: PROVIDER_CREATE_TIMEOUT_MS }
  )
  if (!launch) {
    printResult(created, json, formatProviderWorktree)
    return
  }

  const environment = `id:${created.result.host.id.slice('runtime:'.length)}`
  const worktree = `id:${created.result.worktree.id}`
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
  try {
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
    const cause = error instanceof Error ? error.message : String(error)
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
