import type {
  AgentHookInstallStatus as Status,
  AgentHookTarget as Target
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { claudeHookService } from '../../claude/hook-service'
import * as reg from './managed-agent-hook-registry'
import { clearManagedAgentHookOutcomes } from './managed-agent-hook-status-report'

export type ManagedAgentHookRemoveOptions = {
  agents?: readonly Target[]
  launchSettings?: AgentLaunchProfileSettings
}
export type ManagedAgentHookCleanupOptions = ManagedAgentHookRemoveOptions & {
  keepSharedEntries?: boolean
}
export type ManagedAgentHookCleanupResult = {
  statuses: Status[]
  removedAgents: Target[]
  failedAgents: Target[]
  retainedSharedAgents: Target[]
}

const ASYNC = new Set<Target>(reg.MANAGED_AGENT_HOOK_ASYNC_REMOVERS.map(([a]) => a))
const SHARED = 'Managed hook entries were retained for another Orca instance.'
const err = (agent: Target, e: unknown): Status => ({
  agent,
  state: 'error',
  configPath: '',
  managedHooksPresent: false,
  detail: e instanceof Error ? e.message : String(e)
})
const pick = <T extends readonly [Target, unknown]>(l: readonly T[], a?: readonly Target[]) =>
  a ? l.filter(([k]) => a.includes(k)) : l
const runEach = <T>(
  l: readonly (readonly [Target, T])[],
  fn: (a: Target, f: T) => Status | Promise<Status>
) =>
  Promise.all(
    l.map(([a, f]) =>
      Promise.resolve()
        .then(() => fn(a, f))
        .catch((e) => err(a, e))
    )
  )

export const removeManagedAgentHooksAsync = (opts: ManagedAgentHookRemoveOptions = {}) => {
  const list = pick(reg.MANAGED_AGENT_HOOK_ASYNC_REMOVERS, opts.agents)
  clearManagedAgentHookOutcomes(list.map(([a]) => a))
  return runEach(list, (_a, remove) => remove())
}

export const getManagedAgentHookStatuses = (
  opts: { agents?: readonly Target[]; includeClaudeProfiles?: boolean } = {}
) =>
  runEach(pick(reg.MANAGED_AGENT_HOOK_STATUS_READERS, opts.agents), (a, get) =>
    opts.includeClaudeProfiles && a === 'claude'
      ? claudeHookService.getStatus({ includeProfiles: true })
      : get()
  )

export async function runManagedAgentHookCleanup(
  opts: ManagedAgentHookCleanupOptions,
  deps: {
    removeSync: (o: ManagedAgentHookRemoveOptions) => Promise<Status[]>
    removeAsync?: typeof removeManagedAgentHooksAsync
    getStatuses?: typeof getManagedAgentHookStatuses
  }
): Promise<ManagedAgentHookCleanupResult> {
  const scope = pick(reg.MANAGED_AGENT_HOOK_REMOVERS, opts.agents).map(([a]) => a)
  const statuses: Status[] = []
  const removedAgents: Target[] = []
  const failedAgents: Target[] = []
  const retainedSharedAgents: Target[] = []
  if (!scope.length) {
    return { statuses, removedAgents, failedAgents, retainedSharedAgents }
  }
  const sync = scope.filter((a) => !ASYNC.has(a))
  const asyncA = scope.filter((a) => ASYNC.has(a))
  const ls = opts.launchSettings
  const get = deps.getStatuses ?? getManagedAgentHookStatuses
  const rmA = deps.removeAsync ?? removeManagedAgentHooksAsync
  const rawList = opts.keepSharedEntries
    ? await get({ agents: scope, includeClaudeProfiles: true })
    : [
        ...(sync.length ? await deps.removeSync({ agents: sync, launchSettings: ls }) : []),
        ...(asyncA.length ? await rmA({ agents: asyncA, launchSettings: ls }) : [])
      ]
  const byAgent = new Map(rawList.map((s) => [s.agent, s]))
  for (const agent of scope) {
    const s = byAgent.get(agent) ?? err(agent, 'Managed hook cleanup returned no status.')
    const removed = s.state === 'not_installed' && !s.managedHooksPresent
    const shared = opts.keepSharedEntries || (ASYNC.has(agent) && s.managedHooksPresent)
    const retained = s.state !== 'error' && !removed && shared
    statuses.push(retained ? { ...s, detail: s.detail ?? SHARED } : s)
    ;(removed ? removedAgents : retained ? retainedSharedAgents : failedAgents).push(agent)
  }
  return { statuses, removedAgents, failedAgents, retainedSharedAgents }
}
