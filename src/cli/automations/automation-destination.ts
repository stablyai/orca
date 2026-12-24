// Capture the authority's SSH generation so it can reject removed or re-registered targets at write time.

import type {
  Automation,
  AutomationCreateInput
} from '../../shared/automations/automation-definition'
import { hasExtraAgentArgs } from '../../shared/agent-launch/startup/automation-extra-agent-args'
import { AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'
import {
  AUTOMATION_OWNER_CONFLICT_CODES,
  AutomationOwnerConflictError
} from '../../shared/automations/ownership/automation-owner-conflict'
import type { AutomationDestination } from '../../shared/automations/ownership/automation-owner-precondition'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { SshTargetSummary } from '../../shared/remote-runtime/ssh/ssh-types'
import type { Repo } from '../../shared/repository/repo-types'
import { getRepoRoutingConnectionId } from '../../shared/execution-host/execution-host'
import { getManagedOrcadSshTargetId } from '../../shared/execution-host/managed-orcad-execution-host'
import type { AutomationShowPayload } from './automation-format'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { RuntimeClient } from '../runtime/client'
import { fetchSshTargetSummaries } from '../hosts/host-selector-alternatives'
import { callerChat } from './automation-caller-chat'
import {
  assertAutomationFieldsSupported,
  readAutomationHostCapabilities
} from './automation-host-support'

/** Empty selectors mean the execution host cannot change. */
export type AutomationDestinationTarget = { repo?: string; workspace?: string }

export type AutomationCreateParams = Omit<
  AutomationCreateInput,
  'projectId' | 'setupDecision' | 'timezone'
> & {
  destination?: AutomationDestination
  repo?: string
  setupDecision?: 'run' | 'skip'
  timezone?: string
  workspace?: string
}

async function resolveTargetRepo(
  client: RuntimeClient,
  target: AutomationDestinationTarget
): Promise<{ repo: Repo; worktreeId?: string }> {
  if (target.repo) {
    return {
      repo: (await client.call<{ repo: Repo }>('repo.show', { repo: target.repo })).result.repo
    }
  }
  const worktree = (
    await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree: target.workspace
    })
  ).result.worktree
  const { repo } = (
    await client.call<{ repo: Repo }>('repo.show', { repo: `id:${worktree.repoId}` })
  ).result
  return { repo, worktreeId: worktree.id }
}

// A registered target without a generation needs no fence; an unregistered target is gone.
async function sshTargetGeneration(
  client: RuntimeClient,
  targetId: string
): Promise<number | undefined> {
  const { targets } = await fetchSshTargetSummaries<SshTargetSummary>(client)
  const match = targets.find((candidate) => candidate.id === targetId)
  if (!match) {
    throw new AutomationOwnerConflictError(AUTOMATION_OWNER_CONFLICT_CODES.invalidDestination)
  }
  return match.generation
}

type AutomationWriteTarget = {
  destination?: AutomationDestination
  repo?: Repo
  worktreeId?: string
}

async function resolveAutomationWriteTarget(
  client: RuntimeClient,
  target: AutomationDestinationTarget
): Promise<AutomationWriteTarget> {
  if (!target.repo && !target.workspace) {
    return {}
  }
  const { repo, worktreeId } = await resolveTargetRepo(client, target)
  const connectionId = getRepoRoutingConnectionId(repo)
  if (!connectionId) {
    return { destination: { selector: { kind: 'self' } }, repo, worktreeId }
  }
  const generation = await sshTargetGeneration(client, connectionId)
  return generation === undefined
    ? { repo, worktreeId }
    : {
        destination: {
          selector: { kind: 'ssh', targetId: connectionId, targetGeneration: generation }
        },
        repo,
        worktreeId
      }
}

/** The destination an edit names; the desktop refuses one on a managed SSH host. */
export async function resolveAutomationDestination(
  client: RuntimeClient,
  target: AutomationDestinationTarget
): Promise<AutomationDestination | undefined> {
  return (await resolveAutomationWriteTarget(client, target)).destination
}

/** A local CLI creates a managed SSH host's automation on its Orca server (#24863), by the ids both share. */
async function routeAutomationCreate(
  client: RuntimeClient,
  target: AutomationDestinationTarget,
  create: AutomationCreateParams
): Promise<{ writer: RuntimeClient; params: AutomationCreateParams }> {
  const { destination, repo, worktreeId } = await resolveAutomationWriteTarget(client, target)
  const here = { writer: client, params: { ...create, ...(destination ? { destination } : {}) } }
  const connectionId = repo ? getRepoRoutingConnectionId(repo) : null
  const server =
    repo && connectionId && client.isRemote === false
      ? (await listEnvironments(client.userDataPath)).find(
          (environment) => getManagedOrcadSshTargetId(environment) === connectionId
        )
      : undefined
  if (!repo || !server) {
    return here
  }
  const writer = new RuntimeClient(client.userDataPath, undefined, null, server.id)
  const { repos } = (await writer.call<{ repos: Pick<Repo, 'id'>[] }>('repo.list')).result
  // A project only on the desktop's copy goes to the desktop, which refuses it.
  if (!repos.some((entry) => entry.id === repo.id)) {
    return here
  }
  return {
    writer,
    params: {
      ...create,
      runContext: undefined,
      repo: create.repo === undefined ? undefined : `id:${repo.id}`,
      ...(worktreeId ? { workspace: `id:${worktreeId}` } : {})
    }
  }
}

// Read the authoritative owner for fencing; older hosts omit it and impose no precondition.
export async function resolveAutomationMutationState(
  client: Pick<RuntimeClient, 'call'>,
  id: string
): Promise<AutomationShowPayload> {
  const result = await client.call<AutomationShowPayload>('automation.show', { id })
  return result.result
}

export async function createRepoAutomation(
  client: RuntimeClient,
  target: AutomationDestinationTarget,
  create: AutomationCreateParams
) {
  const clientCapabilities = await assertAutomationFieldsSupported(client, create)
  const { writer, params } = await routeAutomationCreate(client, target, create)
  const writerCapabilities =
    writer === client ? clientCapabilities : await assertAutomationFieldsSupported(writer, create)
  // The host rejects requests that combine a launch patch with legacy extra arguments.
  const useTerminalPatch =
    !hasExtraAgentArgs(create.extraAgentArgs) &&
    (writerCapabilities ?? (await readAutomationHostCapabilities(writer))).includes(
      AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY
    )
  const { extraAgentArgs: _blank, ...rest } = params
  // The caller's chat lives on this client's host, so only a local write names it.
  return writer.call<{ automation: Automation }>('automation.create', {
    ...(useTerminalPatch ? { ...rest, launchSetupPatch: { surface: 'terminal' } } : params),
    ...(writer === client ? callerChat() : {})
  })
}
