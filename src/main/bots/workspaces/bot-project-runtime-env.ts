import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../../shared/bot-types'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { claudeAutoMemoryInUse } from '../../claude/configuration/claude-auto-memory-use'
import type { SessionEnvLaunch } from '../../runtime/agent-session/launch/structured-session-env-resolver'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '#shared/worktree/id'
import {
  projectSecretEnvToDelete,
  scrubProjectSecretEnv
} from '../../credentials/project-secrets/project-runtime-secret-env'
import {
  resolveProjectRuntimeContext,
  type ProjectRuntimeContextStore,
  type ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'

export type BotProjectRuntimeEnvStore = Partial<ProjectRuntimeContextStore> & {
  getFolderWorkspace?: (
    id: string
  ) =>
    | Pick<
        FolderWorkspace,
        'id' | 'projectId' | 'projectGroupId' | 'executionHostId' | 'connectionId'
      >
    | undefined
  getProjectGroups?: () => readonly ProjectGroup[]
}

export type ResolvedBotProjectRuntimeEnv = {
  env: Record<string, string>
  envToDelete: readonly string[]
  effectiveSkillRepoIds: string[]
}

function hasProjectStoreMethods(
  store: BotProjectRuntimeEnvStore | undefined
): store is ProjectRuntimeContextStore {
  return Boolean(store?.getRepo && store?.getProjects && store?.getProjectHostSetups)
}

export function mergeBotEffectiveSkillRepoIds(
  bot: Pick<Bot, 'projectId' | 'skillProjects'>,
  store: BotProjectRuntimeEnvStore | undefined
): string[] {
  const base = [...(bot.skillProjects ?? [])]
  if (!bot.projectId || !hasProjectStoreMethods(store)) {
    return base
  }
  const project = store.getProjects().find((entry) => entry.id === bot.projectId)
  if (!project) {
    return base
  }
  const seen = new Set<string>(base)
  const out: string[] = []
  const addRepoId = (repoId: string | null | undefined): void => {
    if (!repoId || seen.has(repoId)) {
      return
    }
    seen.add(repoId)
    out.push(repoId)
  }
  for (const member of project.members ?? []) {
    addRepoId(member.repoId)
  }
  for (const repoId of project.sourceRepoIds ?? []) {
    addRepoId(repoId)
  }
  for (const setup of store.getProjectHostSetups()) {
    if (setup.projectId === project.id) {
      addRepoId(setup.repoId)
    }
  }
  return [...out, ...base]
}

/** Returns the set of skill names explicitly disabled by the bot's bound Project config. */
export function getBotProjectDisabledSkills(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): ReadonlySet<string> {
  if (!bot.projectId || !store?.getProjects) {
    return new Set()
  }
  const project = store.getProjects().find((entry) => entry.id === bot.projectId)
  const disabled = project?.config?.disabledSkills
  if (!disabled) {
    return new Set()
  }
  return new Set(
    Object.entries(disabled)
      .filter(([, isDisabled]) => isDisabled === true)
      .map(([name]) => name)
  )
}

const DISABLE_AUTO_MEMORY_ENV = 'CLAUDE_CODE_DISABLE_AUTO_MEMORY'

/** Resolves a bot session's project envVars, and keeps a Claude bot to Orca's memory unless Claude's
 *  own is in use. Never seals owner secrets into long-lived bot processes. */
export async function resolveBotSessionEnv(
  bot: Pick<Bot, 'id' | 'projectId' | 'projectSecretGrants' | 'skillProjects'> | null,
  store: BotProjectRuntimeEnvStore | undefined,
  provider: AgentSessionRecord['provider'],
  launch: SessionEnvLaunch | undefined,
  location?: AgentSessionRecord['location'],
  platform: NodeJS.Platform = process.platform
): Promise<{ env: Record<string, string>; envToDelete: readonly string[] }> {
  const workspaceDeletions = workspaceSecretEnvToDelete(store, location)
  if (!bot) {
    return { env: {}, envToDelete: workspaceDeletions }
  }
  const { env, envToDelete: projectDeletions } = await resolveBotProjectRuntimeEnv({
    bot,
    store,
    isOwnerTurn: false
  })
  const envToDelete = [...new Set([...projectDeletions, ...workspaceDeletions])]
  scrubProjectSecretEnv(env, envToDelete, platform)
  if (
    provider !== 'claude' ||
    !launch?.configDir ||
    readEnvironmentVariable(env, DISABLE_AUTO_MEMORY_ENV, platform) !== undefined ||
    (await claudeAutoMemoryInUse(launch.configDir, launch.cwd))
  ) {
    return { env, envToDelete }
  }
  return { env: { ...env, [DISABLE_AUTO_MEMORY_ENV]: '1' }, envToDelete }
}

function workspaceSecretEnvToDelete(
  store: BotProjectRuntimeEnvStore | undefined,
  location: AgentSessionRecord['location'] | undefined
): readonly string[] {
  if (
    !location ||
    !isNativeLocalLocation(location) ||
    (location.workspaceKind !== 'git-worktree' && location.workspaceKind !== 'folder') ||
    !store?.getProjects
  ) {
    return []
  }
  const scope = parseWorkspaceKey(location.workspaceId)
  let projectId: string | undefined
  if (scope?.type === 'folder') {
    const folder = store.getFolderWorkspace?.(scope.folderWorkspaceId)
    if (
      folder &&
      getFolderWorkspaceHostId(folder, store.getProjectGroups?.() ?? []) ===
        location.executionHostId
    ) {
      projectId = folder.projectId
    }
  } else {
    const workspace = splitWorktreeId(scope?.worktreeId ?? location.workspaceId)
    if (workspace?.repoId) {
      projectId = store
        .getProjectHostSetups?.()
        .find(
          (entry) => entry.repoId === workspace.repoId && entry.hostId === location.executionHostId
        )?.projectId
    }
  }
  const project = projectId
    ? store.getProjects().find((entry) => entry.id === projectId)
    : undefined
  return projectSecretEnvToDelete(project?.config?.secretConnectors)
}

/** Resolves a Bot's Project envVars and granted secrets. Fails closed if an owner-turn granted secret is unbound or fails resolution. */
export async function resolveBotProjectRuntimeEnv(args: {
  bot: Pick<Bot, 'id' | 'projectId' | 'projectSecretGrants' | 'skillProjects'>
  store: BotProjectRuntimeEnvStore | undefined
  isOwnerTurn: boolean
  resolveSecrets?: ResolveProjectRuntimeContextArgs['resolveSecrets']
}): Promise<ResolvedBotProjectRuntimeEnv> {
  const { bot, store, isOwnerTurn } = args
  if (!bot.projectId || !hasProjectStoreMethods(store)) {
    return {
      env: {},
      envToDelete: [],
      effectiveSkillRepoIds: [...(bot.skillProjects ?? [])]
    }
  }

  const context = await resolveProjectRuntimeContext({
    store,
    projectId: bot.projectId,
    principal: {
      kind: 'bot',
      isOwnerTurn,
      secretGrants: bot.projectSecretGrants
    },
    stage: 'runtime',
    timeoutMs: 5_000,
    resolveSecrets: args.resolveSecrets
  })

  if (isOwnerTurn && context.timedOut) {
    throw new Error(
      'Bot cannot run because resolving granted Project secrets timed out on this host. Check your secret manager session and try again.'
    )
  }

  if (
    isOwnerTurn &&
    (context.missingRequiredSecrets.length > 0 || context.failedRequiredSecrets.length > 0)
  ) {
    const missing = context.missingRequiredSecrets
    const failed = context.failedRequiredSecrets.map((entry) => entry.name)
    const names = [...missing, ...failed].join(', ')
    throw new Error(
      `Bot cannot run with granted Project secrets unavailable on this host: ${names}. Bind them in Project Settings → Secrets & environment.`
    )
  }

  const seen = new Set<string>()
  const effectiveSkillRepoIds: string[] = []
  for (const id of [...context.primaryMemberRepoIds, ...(bot.skillProjects ?? [])]) {
    if (!seen.has(id)) {
      seen.add(id)
      effectiveSkillRepoIds.push(id)
    }
  }

  return {
    env: context.env,
    envToDelete: context.envToDelete,
    effectiveSkillRepoIds
  }
}
