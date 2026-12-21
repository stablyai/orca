import { HostError, type HostAdapter, type HostAgent } from '../bridge/host-contract'
import { isOrcaPaneId, type OrcaAdapter, type OrcaSpawnRequest } from './orca'

export type TransitionAdapter = HostAdapter & Pick<OrcaAdapter, 'spawn' | 'repoRemotes'>

/** A host that is not installed or not running has no panes; any other failure is real. */
async function listIfAvailable<T>(list: () => Promise<T[]>): Promise<T[] | HostError> {
  try {
    return await list()
  } catch (error) {
    if (error instanceof HostError && error.kind === 'unavailable') {
      return error
    }
    throw error
  }
}

async function merge<T>(daemon: () => Promise<T[]>, legacy: () => Promise<T[]>): Promise<T[]> {
  const [current, old] = await Promise.all([listIfAvailable(daemon), listIfAvailable(legacy)])
  if (current instanceof HostError && old instanceof HostError) {
    throw old
  }
  return [current, old].flatMap((list) => (list instanceof HostError ? [] : list))
}

/** Lists legacy panes beside daemon panes and opens new workers in the daemon. */
export function createTransitionAdapter(
  daemon: OrcaAdapter,
  legacy: HostAdapter
): TransitionAdapter {
  const agents = (): Promise<HostAgent[]> => merge(daemon.agents, legacy.agents)

  /** The host that owns a pane ID or an agent name. */
  async function owner(target: string): Promise<HostAdapter> {
    if (isOrcaPaneId(target)) {
      return daemon
    }
    const matches = (await agents()).filter(
      (agent) => agent.paneId === target || agent.name === target
    )
    // Why: acting on a guess could close or type into the wrong worker.
    if (matches.length > 1) {
      throw new HostError(
        'invalid-argument',
        `more than one pane is named ${JSON.stringify(target)}`
      )
    }
    return matches[0] && isOrcaPaneId(matches[0].paneId) ? daemon : legacy
  }

  return {
    kind: 'orca',
    where: daemon.where,
    agents,
    repoRemotes: daemon.repoRemotes,
    seats: () => merge(daemon.seats, legacy.seats),
    spawn: async (request: OrcaSpawnRequest) => {
      if ((await agents()).some((agent) => agent.name === request.name)) {
        throw new HostError('invalid-argument', `${request.name} is already running`)
      }
      return daemon.spawn(request)
    },
    start: async (request) => (await owner(request.paneId)).start(request),
    tell: async (target, text) => (await owner(target)).tell(target, text),
    interrupt: async (target) => (await owner(target)).interrupt(target),
    wait: async (request) => (await owner(request.target)).wait(request),
    focus: async (target) => (await owner(target)).focus(target),
    // Pane IDs alone say which host they belong to, so an exited pane still closes.
    close: (paneId) => (isOrcaPaneId(paneId) ? daemon : legacy).close(paneId)
  }
}
