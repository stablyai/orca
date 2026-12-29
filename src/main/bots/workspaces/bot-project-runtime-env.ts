import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../../shared/bot-types'
import {
  linkedProjectRepoIds,
  projectRepoIds,
  type BotLinkedProjectCatalog
} from '#shared/bots/projects/bot-linked-projects'
import type { Repo } from '#shared/repository/repo-types'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { claudeAutoMemoryInUse } from '../../claude/configuration/claude-auto-memory-use'
import type { SessionEnvLaunch } from '../../runtime/agent-session/launch/structured-session-env-resolver'
import {
  resolveProjectRuntimeContext,
  type ProjectRuntimeContextStore,
  type ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'
import { botProjectCatalogFromStore } from '../projects/bot-project-catalog'

export type BotProjectRuntimeEnvStore = Partial<ProjectRuntimeContextStore> & {
  getRepos?: () => readonly Repo[]
}

export type ResolvedBotProjectRuntimeEnv = {
  env: Record<string, string>
  effectiveSkillRepoIds: string[]
}

function hasProjectStoreMethods(
  store: BotProjectRuntimeEnvStore | undefined
): store is ProjectRuntimeContextStore {
  return Boolean(store?.getRepo && store?.getProjects && store?.getProjectHostSetups)
}

function catalogOf(
  store: BotProjectRuntimeEnvStore | undefined
): BotLinkedProjectCatalog | undefined {
  return store?.getProjects ? botProjectCatalogFromStore(store) : undefined
}

/** Every repo id whose skills the bot loads: its bound Project, linked Folder Projects and explicit picks. */
export function mergeBotEffectiveSkillRepoIds(
  bot: Pick<Bot, 'projectId' | 'skillProjects' | 'linkedProjects'>,
  store: BotProjectRuntimeEnvStore | undefined
): string[] {
  const base = [...(bot.skillProjects ?? [])]
  const catalog = catalogOf(store)
  if (!catalog) {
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
  const boundProject = bot.projectId
    ? catalog.projects.find((entry) => entry.id === bot.projectId)
    : undefined
  if (boundProject) {
    for (const repoId of projectRepoIds(boundProject, catalog)) {
      addRepoId(repoId)
    }
  }
  for (const repoId of linkedProjectRepoIds(bot, catalog)) {
    addRepoId(repoId)
  }
  return [...out, ...base]
}

/** Returns the set of skill names explicitly disabled by the bot's bound or linked Projects. */
export function getBotProjectDisabledSkills(
  bot: Pick<Bot, 'projectId' | 'linkedProjects'>,
  store: BotProjectRuntimeEnvStore | undefined
): ReadonlySet<string> {
  const catalog = catalogOf(store)
  if (!catalog) {
    return new Set()
  }
  const projectIds = new Set<string>()
  if (bot.projectId) {
    projectIds.add(bot.projectId)
  }
  for (const link of bot.linkedProjects ?? []) {
    projectIds.add(link.projectId)
  }
  const disabled = new Set<string>()
  for (const project of catalog.projects) {
    if (!projectIds.has(project.id)) {
      continue
    }
    for (const [name, isDisabled] of Object.entries(project.config?.disabledSkills ?? {})) {
      if (isDisabled === true) {
        disabled.add(name)
      }
    }
  }
  return disabled
}

const DISABLE_AUTO_MEMORY_ENV = 'CLAUDE_CODE_DISABLE_AUTO_MEMORY'

/** Resolves a bot session's project envVars, and keeps a Claude bot to Orca's memory unless Claude's
 *  own is in use. Never seals owner secrets into long-lived bot processes. */
export async function resolveBotSessionEnv(
  bot: Pick<
    Bot,
    'id' | 'projectId' | 'projectSecretGrants' | 'skillProjects' | 'linkedProjects'
  > | null,
  store: BotProjectRuntimeEnvStore | undefined,
  provider: AgentSessionRecord['provider'],
  launch: SessionEnvLaunch | undefined,
  platform: NodeJS.Platform = process.platform
): Promise<Record<string, string>> {
  if (!bot) {
    return {}
  }
  const { env } = await resolveBotProjectRuntimeEnv({ bot, store, isOwnerTurn: false })
  if (
    provider !== 'claude' ||
    !launch?.configDir ||
    readEnvironmentVariable(env, DISABLE_AUTO_MEMORY_ENV, platform) !== undefined ||
    (await claudeAutoMemoryInUse(launch.configDir, launch.cwd))
  ) {
    return env
  }
  return { ...env, [DISABLE_AUTO_MEMORY_ENV]: '1' }
}

/** Resolves a Bot's Project envVars and granted secrets. Fails closed if an owner-turn granted secret is unbound or fails resolution. */
export async function resolveBotProjectRuntimeEnv(args: {
  bot: Pick<Bot, 'id' | 'projectId' | 'projectSecretGrants' | 'skillProjects' | 'linkedProjects'>
  store: BotProjectRuntimeEnvStore | undefined
  isOwnerTurn: boolean
  resolveSecrets?: ResolveProjectRuntimeContextArgs['resolveSecrets']
}): Promise<ResolvedBotProjectRuntimeEnv> {
  const { bot, store, isOwnerTurn } = args
  const catalog = catalogOf(store)
  const linkedIds = catalog ? linkedProjectRepoIds(bot, catalog) : []
  if (!bot.projectId || !hasProjectStoreMethods(store)) {
    return {
      env: {},
      effectiveSkillRepoIds: mergeBotEffectiveSkillRepoIds(bot, store)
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
  for (const id of [...context.primaryMemberRepoIds, ...linkedIds, ...(bot.skillProjects ?? [])]) {
    if (!seen.has(id)) {
      seen.add(id)
      effectiveSkillRepoIds.push(id)
    }
  }

  return {
    env: context.env,
    effectiveSkillRepoIds
  }
}
