import type { Bot } from '#shared/bot-types'
import type { BotProjectChoices } from '#shared/bots/workspaces/bot-project-choices'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** This computer's projects as the pickers draw them, field by field, and the one the bot has. */
export function botProjectChoices(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'projectId'>
): BotProjectChoices {
  const repos = runtime.parts.catalog.listVisibleRepos()
  const setups = runtime.listVisibleProjectHostSetups()
  return {
    projects: runtime
      .listProjects()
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
      .map(({ id, displayName, path }) => ({ id, displayName, path }))
  }
}
