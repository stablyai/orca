import type { Bot } from '#shared/bot-types'
import type { BotProjectChoices } from '#shared/bots/workspaces/bot-project-choices'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Repo } from '#shared/repository/repo-types'

/** What a teammate may choose, as the pickers draw it, field by field: this computer's projects, and the
 *  one the bot has. */
export function botProjectChoices(
  bot: Pick<Bot, 'projectId'>,
  projects: readonly Project[],
  setups: readonly ProjectHostSetup[],
  repos: readonly Repo[]
): BotProjectChoices {
  return {
    projects: projects
      .filter(
        (project) =>
          project.id === bot.projectId ||
          getProjectHostIds(project, setups, repos).has(LOCAL_EXECUTION_HOST_ID)
      )
      .map(({ id, displayName, badgeColor, config }) => ({
        id,
        displayName,
        badgeColor,
        ...(id === bot.projectId && config?.secretDeclarations
          ? {
              config: {
                secretDeclarations: config.secretDeclarations.map(({ name, description }) => ({
                  name,
                  description
                }))
              }
            }
          : {})
      })),
    repos: repos
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map(({ id, displayName }) => ({ id, displayName }))
  }
}

export const teammateProjectChoices = (
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'projectId'>
): BotProjectChoices =>
  botProjectChoices(
    bot,
    runtime.listProjects(),
    runtime.listVisibleProjectHostSetups(),
    runtime.parts.catalog.listVisibleRepos()
  )

/** The repos whose skills a teammate may link or read: the offered ones, and those the bot has. */
export const teammateSkillRepoIds = (
  offered: BotProjectChoices,
  bot: Pick<Bot, 'skillProjects'> | undefined
): ReadonlySet<string> =>
  new Set([...offered.repos.map(({ id }) => id), ...(bot?.skillProjects ?? [])])

/** Whether an update names only projects a teammate is offered, or ones the bot has already. */
export function choosesOfferedProjects(
  { projectId, skillProjects = [] }: { projectId?: string | null; skillProjects?: string[] },
  bot: Pick<Bot, 'skillProjects'>,
  offered: BotProjectChoices
): boolean {
  const repoIds = teammateSkillRepoIds(offered, bot)
  return (
    (!projectId || offered.projects.some(({ id }) => id === projectId)) &&
    skillProjects.every((id) => repoIds.has(id))
  )
}
