import { normalizeProjectAgentLaunchDefaults } from '../../../../shared/agent-launch/choices/project-agent-launch-defaults'
import type { Repo } from '../../../../shared/repository/repo-types'

type AgentLaunchDefaultsUpdate = Repo['agentLaunchDefaults'] | null | undefined

/** Empty defaults clear on both the host and this store; only null clears across the transport. */
export function sanitize(value: AgentLaunchDefaultsUpdate): AgentLaunchDefaultsUpdate {
  return value == null ? value : (normalizeProjectAgentLaunchDefaults(value) ?? null)
}

/** A host from before project agent defaults drops the field and still answers with its row. */
export function hostDropped(
  sent: AgentLaunchDefaultsUpdate,
  updatedRepo: Repo | null | undefined
): boolean {
  return (
    sent !== undefined &&
    JSON.stringify(updatedRepo?.agentLaunchDefaults ?? null) !== JSON.stringify(sent)
  )
}

export function apply(repo: Repo, update: AgentLaunchDefaultsUpdate): Repo {
  if (update === null) {
    const { agentLaunchDefaults: _defaults, ...withoutDefaults } = repo
    return withoutDefaults
  }
  return update === undefined ? repo : { ...repo, agentLaunchDefaults: update }
}
