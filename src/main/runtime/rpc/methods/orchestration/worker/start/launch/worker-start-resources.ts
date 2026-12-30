import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentJournalSkillRef } from '#shared/agent-session/journal/agent-session-journal-types'
import { isNativeChatSkillForAgent } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '#shared/agent-accounts/claude/claude-profile-routing'
import { getClaudeProfileRouter } from '../../../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { discoverSkillsOnTarget } from '../../../../../../../skills/discovery/skill-discovery-target'
import { resolveDiscoveryTarget } from '../../../../skills/skills-discovery-target'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

export type WorkerStartResources = {
  skill?: AgentJournalSkillRef
  pendingSkill?: string
  accountEnv?: Record<string, string>
}

type ResourceArgs = {
  runtime: OrcaRuntimeService
  params: { skill?: string; account?: string; terminal?: string }
  agent: TuiAgent | undefined
  mode: 'structured' | 'terminal'
  reusesSession?: boolean
  worktree?: { id: string; repoId: string }
  repo?: string
}

function assertNewLaunch(args: ResourceArgs): asserts args is ResourceArgs & { agent: TuiAgent } {
  if (args.params.terminal || args.reusesSession) {
    throw new OrchestrationError(
      'invalid_argument',
      '--skill and --account require a newly launched worker; existing sessions and follow-ups cannot change them.'
    )
  }
  if (!args.agent) {
    throw new OrchestrationError('invalid_argument', '--skill and --account require --agent.')
  }
  if (args.params.skill && (args.mode !== 'structured' || args.agent !== 'codex')) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Agent ${args.agent} cannot attach --skill in this launch mode. Use Codex in Chat mode for structured skill attachments.`
    )
  }
}

/** Where the worker runs; skills and accounts resolve only on a local, non-WSL runtime. */
async function resolveLocalExecution(args: ResourceArgs) {
  const { runtime } = args
  const repo = args.repo ? await runtime.showRepo(args.repo) : undefined
  const target = args.worktree
    ? await runtime.parts.commands.resolveRuntimeFileTarget(`id:${args.worktree.id}`)
    : undefined
  const host = await runtime.parts.catalog.resolveAgentDetectionHost(args.worktree?.id, repo?.id)
  const projectRuntime = host.kind === 'local' ? host.context?.projectRuntime : undefined
  const remoteTarget = Boolean(target?.executionHostId && target.executionHostId !== 'local')
  const remoteRepo = Boolean(repo && getRepoExecutionHostId(repo) !== 'local')
  const unusableRuntime =
    projectRuntime?.status === 'repair-required' ||
    (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl')
  if (remoteTarget || host.kind !== 'local' || remoteRepo || unusableRuntime) {
    throw new OrchestrationError(
      'capability_unsupported',
      '--skill and --account must be resolved on the executing runtime. Use --on for a served host; legacy SSH and desktop-managed WSL launches are unsupported.'
    )
  }
  return { repo, target, projectRuntime }
}

async function managedAccountHome(
  runtime: OrcaRuntimeService,
  agent: TuiAgent,
  account: string
): Promise<string | undefined> {
  const settings = runtime.parts.host.requireStore().getSettings()
  if (agent === 'codex') {
    return settings.codexManagedAccounts?.find(
      (entry) =>
        entry.id === account &&
        (!entry.signedOutAt || entry.lastAuthenticatedAt > entry.signedOutAt) &&
        entry.managedHomeRuntime !== 'wsl'
    )?.managedHomePath
  }
  if (agent !== 'claude') {
    throw new OrchestrationError(
      'capability_unsupported',
      `Agent ${agent} does not support --account; managed Claude and Codex accounts are supported.`
    )
  }
  const saved = settings.claudeManagedAccounts?.find(
    (entry) => entry.id === account && !entry.signedOutAt && entry.managedAuthRuntime !== 'wsl'
  )
  const router = getClaudeProfileRouter()
  if (!saved || !router) {
    return undefined
  }
  const home = await router.prepareAccount(saved.id)
  return router.accountLogin(saved.id) ? home : undefined
}

async function resolveAccountEnv(
  runtime: OrcaRuntimeService,
  agent: TuiAgent,
  account: string
): Promise<Record<string, string>> {
  const home = await managedAccountHome(runtime, agent, account)
  if (!home || !(await stat(home).catch(() => null))?.isDirectory()) {
    throw new OrchestrationError(
      'invalid_argument',
      `Account ${account} does not exist or is unavailable for ${agent} on this host.`
    )
  }
  return agent === 'codex'
    ? { CODEX_HOME: home }
    : { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home }
}

function assertSkillEnabled(
  runtime: OrcaRuntimeService,
  skill: string,
  repoId: string | undefined,
  projectRuntime: Awaited<ReturnType<typeof resolveLocalExecution>>['projectRuntime']
): void {
  const store = runtime.parts.host.requireStore()
  const projectId =
    projectRuntime?.status === 'resolved'
      ? projectRuntime.runtime.projectId
      : store.getProjectHostSetups?.().find((setup) => setup.repoId === repoId)?.projectId
  const project = store.getProjects?.().find((entry) => entry.id === projectId)
  if (project?.config?.disabledSkills?.[skill] === true) {
    throw new OrchestrationError('invalid_argument', `Skill ${skill} is disabled in this project.`)
  }
}

async function discoverWorkerSkill(args: {
  runtime: OrcaRuntimeService
  agent: TuiAgent
  skill: string
  worktreeId: string
  cwd: string | undefined
  accountEnv: Record<string, string> | undefined
}): Promise<AgentJournalSkillRef> {
  const { runtime, agent, skill } = args
  const resolvedTarget = await resolveDiscoveryTarget(
    { worktreeId: args.worktreeId, cwd: args.cwd, names: [skill] },
    runtime.parts.catalog
  )
  const linkedSkillsFolder = runtime.parts.bots.botLinkedSkillsFolderOfHome(args.worktreeId)
  const discoveryTarget =
    linkedSkillsFolder && resolvedTarget.kind === 'native-host'
      ? { ...resolvedTarget, linkedSkillsFolder }
      : resolvedTarget
  const providerRootOverrides = await runtime.resolveSkillDiscoveryProviderRoots(discoveryTarget)
  const home = args.accountEnv?.CODEX_HOME ?? args.accountEnv?.CLAUDE_CONFIG_DIR
  const accountSkills =
    home && (agent === 'codex' || agent === 'claude') ? { [agent]: join(home, 'skills') } : {}
  const discovered = await discoverSkillsOnTarget(discoveryTarget, [], {
    providerRootOverrides: { ...providerRootOverrides, ...accountSkills }
  })
  const matches = discovered.skills.filter(
    (entry) => entry.name === skill && isNativeChatSkillForAgent(agent, entry, discovered)
  )
  if (matches.length !== 1) {
    throw new OrchestrationError(
      'invalid_argument',
      `Skill ${skill} ${matches.length ? 'is ambiguous' : 'was not found'} for ${agent} on this host.`
    )
  }
  return { name: matches[0]!.name, path: matches[0]!.skillFilePath }
}

export async function resolveWorkerStartResources(
  args: ResourceArgs
): Promise<WorkerStartResources> {
  const { runtime, params } = args
  if (!params.skill && !params.account) {
    return {}
  }
  assertNewLaunch(args)
  const { agent } = args
  const { repo, target, projectRuntime } = await resolveLocalExecution(args)
  const resources: WorkerStartResources = {}
  if (params.account) {
    resources.accountEnv = await resolveAccountEnv(runtime, agent, params.account)
  }
  if (!params.skill) {
    return resources
  }
  assertSkillEnabled(runtime, params.skill, args.worktree?.repoId ?? repo?.id, projectRuntime)
  if (!args.worktree) {
    return { ...resources, pendingSkill: params.skill }
  }
  resources.skill = await discoverWorkerSkill({
    runtime,
    agent,
    skill: params.skill,
    worktreeId: args.worktree.id,
    cwd: target?.worktree.path ?? repo?.path,
    accountEnv: resources.accountEnv
  })
  return resources
}
