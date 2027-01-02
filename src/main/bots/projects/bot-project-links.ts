// A bot's linked Folder Projects: validate and save the link on its record, resolve its folders on
// this host, and relink the skills it loads. Removing a link never touches the project or its folder.
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  BOT_MAX_LINKED_PROJECTS,
  BotLinkedProjectSchema,
  botLinkedProjectFromProject,
  isFolderProject,
  matchProjectsBySelector,
  resolveBotLinkedProjects,
  type BotLinkedProject,
  type BotLinkedProjectCatalog,
  type BotLinkedProjectView
} from '#shared/bots/projects/bot-linked-projects'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import type { BotController } from '../core/bot-controller'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds
} from '../workspaces/bot-project-runtime-env'
import { relinkBotSkills } from '../skills/bot-skill-projects'

export type BotProjectLinksRuntime = {
  parts: {
    bots: {
      records: Pick<BotController, 'assertEnabled' | 'list' | 'update'>
    }
    catalog: {
      listRepos: () => readonly Repo[]
    }
  }
  listProjects: () => readonly Project[]
  listVisibleProjectHostSetups: () => readonly ProjectHostSetup[]
}

export function botProjectCatalog(runtime: BotProjectLinksRuntime): BotLinkedProjectCatalog {
  return {
    projects: runtime.listProjects(),
    repos: runtime.parts.catalog.listRepos(),
    projectHostSetups: runtime.listVisibleProjectHostSetups()
  }
}

export function botLinkedProjectViews(
  runtime: BotProjectLinksRuntime,
  bot: Pick<Bot, 'linkedProjects'>
): BotLinkedProjectView[] {
  return resolveBotLinkedProjects(bot, botProjectCatalog(runtime), LOCAL_EXECUTION_HOST_ID)
}

function botById(runtime: BotProjectLinksRuntime, botId: string): Bot {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('No such bot.')
  }
  return bot
}

/** A linked project by exact id, or its current display name (saved name when unresolved). */
function findLinkedProject(
  entries: readonly BotLinkedProject[],
  selector: string,
  catalog: BotLinkedProjectCatalog
): BotLinkedProject | undefined {
  const wanted = selector.trim()
  if (!wanted) {
    return undefined
  }
  const exact = entries.find((entry) => entry.projectId === wanted)
  if (exact) {
    return exact
  }
  const lower = wanted.toLowerCase()
  const projectNames = new Map(
    catalog.projects.map((project) => [project.id, project.displayName.toLowerCase()])
  )
  const matches = entries.filter((entry) => {
    const liveName = projectNames.get(entry.projectId)
    return liveName !== undefined ? liveName === lower : entry.displayName.toLowerCase() === lower
  })
  if (matches.length > 1) {
    throw new InvalidArgumentError(
      `More than one linked Folder Project is named ${selector}. Pass its project id instead.`
    )
  }
  return matches[0]
}

function projectStore(runtime: BotProjectLinksRuntime) {
  const repos = runtime.parts.catalog.listRepos()
  return {
    getRepo: (repoId: string) => repos.find((repo) => repo.id === repoId),
    getRepos: () => repos,
    getProjects: () => [...runtime.listProjects()],
    getProjectHostSetups: () => [...runtime.listVisibleProjectHostSetups()]
  }
}

/** Re-link the skills from the bot's bound Project, linked Folder Projects and explicit picks. */
export async function relinkBotProjectSkills(
  runtime: BotProjectLinksRuntime,
  bot: Bot
): Promise<void> {
  const repos = runtime.parts.catalog.listRepos()
  const store = projectStore(runtime)
  const effectiveSkillProjects = mergeBotEffectiveSkillRepoIds(bot, store)
  const disabledSkills = getBotProjectDisabledSkills(bot, store)
  await relinkBotSkills({ ...bot, skillProjects: effectiveSkillProjects }, repos, disabledSkills)
}

export async function linkBotFolderProject(
  runtime: BotProjectLinksRuntime,
  botId: string,
  selector: string,
  options?: { replace?: string }
): Promise<{ bot: Bot; projects: BotLinkedProjectView[] }> {
  runtime.parts.bots.records.assertEnabled()
  botById(runtime, botId)
  const catalog = botProjectCatalog(runtime)
  const matches = matchProjectsBySelector(selector, catalog.projects)
  if (matches.length === 0) {
    throw new InvalidArgumentError(`No Project matches ${selector}.`)
  }
  if (matches.length > 1) {
    throw new InvalidArgumentError(
      `More than one Project is named ${selector}. Pass its project id instead.`
    )
  }
  const project = matches[0]!
  if (!isFolderProject(project, catalog.repos)) {
    throw new InvalidArgumentError(
      `${project.displayName} is not a Folder Project. Only registered Folder Projects can be linked.`
    )
  }
  const built = botLinkedProjectFromProject(project, catalog, LOCAL_EXECUTION_HOST_ID)
  const checked = BotLinkedProjectSchema.safeParse(built)
  if (!checked.success) {
    throw new InvalidArgumentError(
      `${project.displayName} cannot be linked: ${checked.error.issues[0]?.message ?? 'invalid project reference'}.`
    )
  }
  const reference = checked.data
  if (!reference.folders?.length) {
    throw new InvalidArgumentError(
      `${project.displayName} has no registered folder to link on this computer.`
    )
  }
  const replace = options?.replace?.trim()
  const bot = await runtime.parts.bots.records.update(botId, (current) => {
    if (current.projectId === reference.projectId) {
      throw new InvalidArgumentError(`${project.displayName} is already this bot's bound Project.`)
    }
    const existing = current.linkedProjects ?? []
    const replaced = replace ? findLinkedProject(existing, replace, catalog) : undefined
    if (replace && !replaced) {
      throw new InvalidArgumentError(`No linked Folder Project matches ${replace}.`)
    }
    const remaining = existing.filter((entry) => entry.projectId !== replaced?.projectId)
    if (remaining.some((entry) => entry.projectId === reference.projectId)) {
      throw new InvalidArgumentError(`${project.displayName} is already linked to this bot.`)
    }
    if (remaining.length >= BOT_MAX_LINKED_PROJECTS) {
      throw new InvalidArgumentError(
        `A bot can link at most ${BOT_MAX_LINKED_PROJECTS} Folder Projects.`
      )
    }
    return {
      linkedProjects: replaced
        ? existing.map((entry) => (entry.projectId === replaced.projectId ? reference : entry))
        : [...existing, reference]
    }
  })
  await relinkBotProjectSkills(runtime, bot).catch(() => undefined)
  return { bot, projects: botLinkedProjectViews(runtime, bot) }
}

export async function unlinkBotFolderProject(
  runtime: BotProjectLinksRuntime,
  botId: string,
  selector: string
): Promise<{ bot: Bot; projects: BotLinkedProjectView[] }> {
  runtime.parts.bots.records.assertEnabled()
  const currentBot = botById(runtime, botId)
  const existing = currentBot.linkedProjects ?? []
  const matched = findLinkedProject(existing, selector, botProjectCatalog(runtime))
  if (!matched) {
    throw new InvalidArgumentError(`No linked Folder Project matches ${selector}.`)
  }
  const bot = await runtime.parts.bots.records.update(botId, (current) => {
    const links = current.linkedProjects ?? []
    const next = links.filter((entry) => entry.projectId !== matched.projectId)
    if (next.length === links.length) {
      return null
    }
    return { linkedProjects: next }
  })
  await relinkBotProjectSkills(runtime, bot).catch(() => undefined)
  return { bot, projects: botLinkedProjectViews(runtime, bot) }
}
