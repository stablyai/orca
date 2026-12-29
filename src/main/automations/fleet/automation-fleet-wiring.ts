import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationBotLauncher, AutomationLauncher } from '../launch/automation-launch'
import { withFleetPlacement, type FleetLauncherDeps } from './automation-fleet-launcher'

/** Main's launchers with the fleet's "Runs on" in front; the heavy start path loads on first use. */
export function fleetAutomationLaunchers(runtime: OrcaRuntimeService, store: Store) {
  const deps: FleetLauncherDeps = {
    runtime,
    botOf: (automation) =>
      automation.bot
        ? (runtime.parts.bots.records.list().find((bot) => bot.id === automation.bot?.botId) ??
          null)
        : null,
    start: async (request) =>
      (await import('./automation-fleet-start')).startFleetRun(runtime, request),
    watch: async (placement) =>
      (await import('./automation-fleet-watch')).watchFleetRun({ runtime }, placement.dispatchId)
  }
  return {
    repo: (launcher: AutomationLauncher): AutomationLauncher =>
      withFleetPlacement(
        launcher,
        deps,
        (target) => target.repo,
        (request) => request.automation.workspaceId ?? request.target.repo.id
      ),
    bot: (launcher: AutomationBotLauncher): AutomationBotLauncher =>
      withFleetPlacement(
        launcher,
        deps,
        // Only the bot's bound project: the repos it merely reads skills from are not its to work in.
        (target) => {
          const project = target.bot.projectId
            ? store.getProjects().find((entry) => entry.id === target.bot.projectId)
            : undefined
          const repoId = project?.members?.find((member) => member.repoId)?.repoId
          return repoId ? (store.getRepos().find((repo) => repo.id === repoId) ?? null) : null
        },
        (request) => request.target.workspaceId
      )
  }
}
