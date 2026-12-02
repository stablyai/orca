import type { AppState } from '@/store/types'
import { isCompleteAgentInventoryKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalWindowsRuntimeDefault } from '../../../../shared/execution-host/project-runtime-preference'

/**
 * Every agent CLI found on this computer: Windows/macOS/Linux itself plus each local WSL distro,
 * so an agent installed only inside WSL can still be asked about. Null until any list has loaded.
 */
let cachedSource: AppState['localDetectedAgentIdsByContext'] | undefined
let cachedAgents: TuiAgent[] | null = null
let cachedWslAgents: ReadonlySet<TuiAgent> = new Set()

export function readThisComputerDetectedAgents(
  state: Pick<AppState, 'localDetectedAgentIdsByContext'>
): TuiAgent[] | null {
  // Why cache by identity: the store replaces this record only when an inventory loads.
  if (state.localDetectedAgentIdsByContext === cachedSource) {
    return cachedAgents
  }
  cachedSource = state.localDetectedAgentIdsByContext
  // The complete lists ignore the disabled-agents setting; a disabled agent is never asked about.
  const entries = Object.entries(state.localDetectedAgentIdsByContext ?? {})
  // The distro inventory may be keyed directly or by the project selecting that distro.
  cachedWslAgents = new Set(
    entries.flatMap(([key, list]) => (/^(?:[^:]+:)?wsl:/.test(key) ? (list ?? []) : []))
  )
  const lists = entries
    .filter(([key]) => !isCompleteAgentInventoryKey(key))
    .map(([, list]) => list)
    .filter((list): list is TuiAgent[] => list !== null)
  cachedAgents = lists.length === 0 ? null : [...new Set(lists.flat())]
  return cachedAgents
}

export function readWslDetectedAgents(
  state: Pick<AppState, 'localDetectedAgentIdsByContext'>
): ReadonlySet<TuiAgent> {
  readThisComputerDetectedAgents(state)
  return cachedWslAgents
}

export function isWslHookRemovalUnavailable(
  state: Pick<AppState, 'localDetectedAgentIdsByContext'>,
  agent: TuiAgent,
  runtime: GlobalWindowsRuntimeDefault | undefined
): boolean {
  return (
    (runtime?.kind === 'wsl' && Boolean(runtime.distro)) || readWslDetectedAgents(state).has(agent)
  )
}

/** Agents found on the computer itself, not inside WSL; null until that list loads. */
export function readHostDetectedAgents(
  state: Pick<AppState, 'localDetectedAgentIdsByContext'>
): readonly TuiAgent[] | null {
  return state.localDetectedAgentIdsByContext?.host ?? null
}
