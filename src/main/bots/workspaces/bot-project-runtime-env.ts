import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { botProjectIds, type Bot } from '#shared/bot-types'
import type { Project } from '#shared/project/project-types'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { claudeAutoMemoryInUse } from '../../claude/configuration/claude-auto-memory-use'
import type { SessionEnvLaunch } from '../../runtime/agent-session/launch/structured-session-env-resolver'
import {
  resolveProjectRuntimeContext,
  type ProjectRuntimeContextStore,
  type ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'

export type BotProjectRuntimeEnvStore = Partial<ProjectRuntimeContextStore>

export type ResolvedBotProjectRuntimeEnv = {
  env: Record<string, string>
  effectiveSkillRepoIds: string[]
}

function hasProjectStoreMethods(
  store: BotProjectRuntimeEnvStore | undefined
): store is ProjectRuntimeContextStore {
  return Boolean(store?.getRepo && store?.getProjects && store?.getProjectHostSetups)
}

function boundProjects(
  bot: Pick<Bot, 'projectId' | 'projectIds'>,
  store: BotProjectRuntimeEnvStore | undefined
): Project[] {
  if (!store?.getProjects) {
    return []
  }
  const byId = new Map(store.getProjects().map((project) => [project.id, project]))
  return botProjectIds(bot)
    .map((projectId) => byId.get(projectId))
    .filter((project): project is Project => project !== undefined)
}

export function mergeBotEffectiveSkillRepoIds(
  bot: Pick<Bot, 'projectId' | 'projectIds' | 'skillProjects'>,
  store: BotProjectRuntimeEnvStore | undefined
): string[] {
  const base = [...(bot.skillProjects ?? [])]
  if (!hasProjectStoreMethods(store)) {
    return base
  }
  const projects = boundProjects(bot, store)
  if (projects.length === 0) {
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
  for (const project of projects) {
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
  }
  return [...out, ...base]
}

/** Returns the set of skill names explicitly disabled by any bound Project config. */
export function getBotProjectDisabledSkills(
  bot: Pick<Bot, 'projectId' | 'projectIds'>,
  store: BotProjectRuntimeEnvStore | undefined
): ReadonlySet<string> {
  const projects = boundProjects(bot, store)
  const disabled = new Set<string>()
  for (const project of projects) {
    const config = project.config?.disabledSkills
    if (!config) {
      continue
    }
    for (const [name, isDisabled] of Object.entries(config)) {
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
    'id' | 'projectId' | 'projectIds' | 'projectSecretGrants' | 'skillProjects'
  > | null,
  store: BotProjectRuntimeEnvStore | undefined,
  provider: AgentSessionRecord['provider'],
  launch: SessionEnvLaunch | undefined,
  platform: NodeJS.Platform = process.platform
): Promise<Record<string, string>> {
  if (!bot) {
    return {}
  }
  const { env } = await resolveBotProjectRuntimeEnv({
    bot,
    store,
    isOwnerTurn: false,
    platform
  })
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
  bot: Pick<Bot, 'id' | 'projectId' | 'projectIds' | 'projectSecretGrants' | 'skillProjects'>
  store: BotProjectRuntimeEnvStore | undefined
  isOwnerTurn: boolean
  resolveSecrets?: ResolveProjectRuntimeContextArgs['resolveSecrets']
  platform?: NodeJS.Platform
}): Promise<ResolvedBotProjectRuntimeEnv> {
  const { bot, store, isOwnerTurn } = args
  const platform = args.platform ?? process.platform
  if (!hasProjectStoreMethods(store)) {
    return {
      env: {},
      effectiveSkillRepoIds: [...(bot.skillProjects ?? [])]
    }
  }
  const projects = boundProjects(bot, store)
  if (projects.length === 0) {
    return {
      env: {},
      effectiveSkillRepoIds: [...(bot.skillProjects ?? [])]
    }
  }

  const contexts = await Promise.all(
    projects.map((project) =>
      resolveProjectRuntimeContext({
        store,
        projectId: project.id,
        principal: {
          kind: 'bot',
          isOwnerTurn,
          secretGrants: bot.projectSecretGrants
        },
        stage: 'runtime',
        timeoutMs: 5_000,
        resolveSecrets: args.resolveSecrets
      })
    )
  )

  if (isOwnerTurn && contexts.some((context) => context.timedOut)) {
    throw new Error(
      'Bot cannot run because resolving granted Project secrets timed out on this host. Check your secret manager session and try again.'
    )
  }

  const missingNames = new Set<string>()
  const failedNames = new Set<string>()
  for (const context of contexts) {
    for (const name of context.missingRequiredSecrets) {
      missingNames.add(name)
    }
    for (const entry of context.failedRequiredSecrets) {
      failedNames.add(entry.name)
    }
  }
  if (isOwnerTurn && (missingNames.size > 0 || failedNames.size > 0)) {
    const names = [...missingNames, ...failedNames].join(', ')
    throw new Error(
      `Bot cannot run with granted Project secrets unavailable on this host: ${names}. Bind them in Project Settings → Secrets & environment.`
    )
  }

  let env: Record<string, string> = {}
  for (const context of contexts) {
    env = overlayEnvironmentVariables(env, context.env, platform)
  }
  const seen = new Set<string>()
  const effectiveSkillRepoIds: string[] = []
  for (const id of [
    ...contexts.flatMap((context) => context.primaryMemberRepoIds),
    ...(bot.skillProjects ?? [])
  ]) {
    if (!seen.has(id)) {
      seen.add(id)
      effectiveSkillRepoIds.push(id)
    }
  }

  return {
    env,
    effectiveSkillRepoIds
  }
}
