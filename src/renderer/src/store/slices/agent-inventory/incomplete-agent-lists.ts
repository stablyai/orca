import type { AgentScan } from '../../../../../shared/rpc-contract/preflight/preflight-params'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** Lists from a host where a folder never answered: an agent missing here may still be installed. */
const incompleteLists = new WeakSet<readonly TuiAgent[]>()

export function isIncompleteAgentList(list: readonly TuiAgent[] | null | undefined): boolean {
  return list != null && incompleteLists.has(list)
}

export function markAgentList(list: TuiAgent[], incomplete: boolean | undefined): TuiAgent[] {
  if (incomplete) {
    incompleteLists.add(list)
  }
  return list
}

/** Same agents and equally complete, so a finished answer replaces an incomplete one. */
export const sameAgentList = (
  existing: readonly TuiAgent[] | null | undefined,
  next: readonly TuiAgent[]
): boolean => {
  if (
    existing == null ||
    existing.length !== next.length ||
    isIncompleteAgentList(existing) !== isIncompleteAgentList(next)
  ) {
    return false
  }
  const existingSet = new Set(existing)
  return existingSet.size === new Set(next).size && next.every((agent) => existingSet.has(agent))
}

export function readAgentListReply(reply: string[] | AgentScan): TuiAgent[] {
  return Array.isArray(reply)
    ? reply.filter(isTuiAgent)
    : markAgentList(reply.agents.filter(isTuiAgent), reply.incomplete)
}

/** The list a launch may pick from, or null when it can't rule out the agent the launch wants. */
export function agentListForLaunch<T extends readonly TuiAgent[]>(
  list: T | null,
  wanted: TuiAgent | 'blank' | null | undefined
): T | null {
  const undecided =
    wanted && wanted !== 'blank' && isIncompleteAgentList(list) && !list?.includes(wanted)
  return undecided ? null : list
}
