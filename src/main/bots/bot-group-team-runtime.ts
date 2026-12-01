import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotGroups } from './bot-group-runtime'
import { BotGroupTeamStore } from './bot-group-team-store'

export type BotGroupTeamRuntime = {
  store: BotGroupTeamStore
  queues: Map<string, Promise<void>>
  groups: ReturnType<typeof runtimeBotGroups>
}

const runtimes = new WeakMap<OrcaRuntimeService, BotGroupTeamRuntime>()

export function runtimeBotGroupTeams(runtime: OrcaRuntimeService): BotGroupTeamRuntime {
  let teams = runtimes.get(runtime)
  if (!teams) {
    teams = {
      store: new BotGroupTeamStore(runtime.getOrchestrationDb().db),
      queues: new Map(),
      groups: runtimeBotGroups(runtime)
    }
    runtimes.set(runtime, teams)
  }
  return teams
}
