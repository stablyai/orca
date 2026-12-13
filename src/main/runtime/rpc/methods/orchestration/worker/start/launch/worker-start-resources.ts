import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRepoExecutionHostId } from '../../../../../../../../shared/execution-host/execution-host'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentJournalSkillRef } from '../../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getNativeChatAgentProfile } from '../../../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { isNativeChatSkillForAgent } from '../../../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../../../../../../shared/agent-accounts/claude/claude-profile-routing'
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

export async function resolveWorkerStartResources(args: {
  runtime: OrcaRuntimeService
  params: { skill?: string; account?: string; terminal?: string }
  agent: TuiAgent | undefined
  mode: 'structured' | 'terminal'
  reusesSession?: boolean
  worktree?: { id: string; repoId: string }
  repo?: string
}): Promise<WorkerStartResources> {
  const { runtime, params, agent } = args
  if (!params.skill && !params.account) {
    return {}
  }
  if (params.terminal || args.reusesSession) {
    throw new OrchestrationError(
      'invalid_argument',
      '--skill and --account require a newly launched worker; existing sessions and follow-ups cannot change them.'
    )
  }
  if (!agent) {
    throw new OrchestrationError('invalid_argument', '--skill and --account require --agent.')
  }
  if (params.skill && (args.mode !== 'structured' || !getNativeChatAgentProfile(agent))) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Agent ${agent} cannot attach --skill in this launch mode. Choose an agent with skills in Chat mode.`
    )
  }
  const repo = args.repo ? await runtime.showRepo(args.repo) : undefined
  const target = args.worktree
    ? await runtime.resolveRuntimeFileTarget(`id:${args.worktree.id}`)
    : undefined
  const executionHostId = target?.executionHostId
  const host = await runtime.resolveAgentDetectionHost(args.worktree?.id, repo?.id)
  const projectRuntime = host.kind === 'local' ? host.context?.projectRuntime : undefined
  if (
    (executionHostId && executionHostId !== 'local') ||
    host.kind !== 'local' ||
    (repo && getRepoExecutionHostId(repo) !== 'local') ||
    projectRuntime?.status === 'repair-required' ||
    (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl')
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      '--skill and --account must be resolved on the executing runtime. Use --on for a served host; legacy SSH and desktop-managed WSL launches are unsupported.'
    )
  }
  const resources: WorkerStartResources = {}
  if (params.account) {
    const settings = runtime.requireStore().getSettings()
    let home: string | undefined
    if (agent === 'claude') {
      const saved = settings.claudeManagedAccounts?.find(
        (entry) =>
          entry.id === params.account && !entry.signedOutAt && entry.managedAuthRuntime !== 'wsl'
      )
      const router = getClaudeProfileRouter()
      if (saved && router) {
        home = await router.prepareAccount(saved.id)
        if (!router.accountLogin(saved.id)) {
          home = undefined
        }
      }
    } else if (agent === 'codex') {
      home = settings.codexManagedAccounts?.find(
        (entry) =>
          entry.id === params.account &&
          (!entry.signedOutAt || entry.lastAuthenticatedAt > entry.signedOutAt) &&
          entry.managedHomeRuntime !== 'wsl'
      )?.managedHomePath
    } else {
      throw new OrchestrationError(
        'capability_unsupported',
        `Agent ${agent} does not support --account; managed Claude and Codex accounts are supported.`
      )
    }
    if (!home || !(await stat(home).catch(() => null))?.isDirectory()) {
      throw new OrchestrationError(
        'invalid_argument',
        `Account ${params.account} does not exist or is unavailable for ${agent} on this host.`
      )
    }
    resources.accountEnv =
      agent === 'codex'
        ? { CODEX_HOME: home }
        : {
            CLAUDE_CONFIG_DIR: home,
            [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home
          }
  }
  if (params.skill) {
    const store = runtime.requireStore()
    const repoId = args.worktree?.repoId ?? repo?.id
    const projectId =
      projectRuntime?.status === 'resolved'
        ? projectRuntime.runtime.projectId
        : store.getProjectHostSetups?.().find((setup) => setup.repoId === repoId)?.projectId
    const project = store.getProjects?.().find((entry) => entry.id === projectId)
    if (project?.config?.disabledSkills?.[params.skill]) {
      throw new OrchestrationError(
        'invalid_argument',
        `Skill ${params.skill} is disabled in this project.`
      )
    }
    if (!args.worktree) {
      return { ...resources, pendingSkill: params.skill }
    }
    const resolvedTarget = await resolveDiscoveryTarget(
      {
        worktreeId: args.worktree?.id,
        cwd: target?.worktree.path ?? repo?.path,
        names: [params.skill]
      },
      runtime
    )
    const linkedSkillsFolder = runtime.botLinkedSkillsFolderOfHome(args.worktree.id)
    const discoveryTarget =
      linkedSkillsFolder && resolvedTarget.kind === 'native-host'
        ? { ...resolvedTarget, linkedSkillsFolder }
        : resolvedTarget
    const providerRootOverrides = await runtime.resolveSkillDiscoveryProviderRoots(discoveryTarget)
    const home = resources.accountEnv?.CODEX_HOME ?? resources.accountEnv?.CLAUDE_CONFIG_DIR
    const discovered = await discoverSkillsOnTarget(discoveryTarget, [], {
      providerRootOverrides: {
        ...providerRootOverrides,
        ...(home && (agent === 'codex' || agent === 'claude')
          ? { [agent]: join(home, 'skills') }
          : {})
      }
    })
    const matches = discovered.skills.filter(
      (skill) => skill.name === params.skill && isNativeChatSkillForAgent(agent, skill, discovered)
    )
    if (matches.length !== 1) {
      throw new OrchestrationError(
        'invalid_argument',
        `Skill ${params.skill} ${matches.length ? 'is ambiguous' : 'was not found'} for ${agent} on this host.`
      )
    }
    resources.skill = { name: matches[0]!.name, path: matches[0]!.skillFilePath }
  }
  return resources
}
