import type { Bot } from '#shared/bot-types'
import { projectsForBot, type BotProjectChoices } from '#shared/bots/workspaces/bot-project-choices'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { userManagedRepos } from '#shared/project/catalog/hidden-projects'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** The owner's projects as the pickers draw them, field by field. */
export function botProjectChoices(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'projectId'>
): BotProjectChoices {
  const repos = runtime.parts.catalog.listVisibleRepos()
  const projects = projectsForBot(
    { projectId: bot.projectId, hostId: LOCAL_EXECUTION_HOST_ID },
    runtime.listProjects(),
    runtime.listVisibleProjectHostSetups(),
    repos
  )
  return {
    projects: projects.map(({ id, displayName, badgeColor, config }) => ({
      id,
      displayName,
      badgeColor,
      ...(id === bot.projectId && config?.secretDeclarations
        ? { config: { secretDeclarations: config.secretDeclarations } }
        : {})
    })),
    // Skills load from this computer's own projects only.
    repos: userManagedRepos(repos)
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map(({ id, displayName, path }) => ({ id, displayName, path }))
  }
}
