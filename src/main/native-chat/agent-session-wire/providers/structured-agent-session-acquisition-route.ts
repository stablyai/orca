import './structured-agent-session-adapter'
import type { StructuredAgentSessionAtRestCommands } from '../options/structured-agent-session-at-rest-commands'
import { AgentSessionAcquisitionRootExitObservedError } from '../acquisition/structured-agent-session-acquisition-errors'
import { stopAgentSessionProviderRoot } from '../termination/structured-agent-session-provider-exit-proof'
import type { StructuredAgentSessionAcquisitionReceipt } from '../startup/structured-agent-session-startup-attempt-contract'
import type {
  StructuredAgentRegistration,
  StructuredAgentRegistry
} from './structured-agent-registry'
import type {
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from './structured-agent-session-adapter'

export type SessionRoute = {
  registration: StructuredAgentRegistration
  state: 'acquiring' | 'live' | 'stopped' | 'kill-delivered'
  acquisition?: StructuredAgentSessionAcquisitionReceipt
}

/** The route retains the actual startup identity until its exit is durably acknowledged. */
export async function acquireSessionRoute(
  input: StructuredAgentSessionAcquireInput,
  registration: StructuredAgentRegistration,
  routes: Map<string, SessionRoute>,
  isClosed: () => boolean
) {
  const route: SessionRoute = {
    registration,
    state: 'acquiring',
    ...(input.attemptId && input.launch
      ? {
          acquisition: {
            attemptId: input.attemptId,
            fence: input.fence,
            spawnToken: input.spawnToken,
            location: input.launch.location
          }
        }
      : {})
  }
  routes.set(input.identity.sessionId, route)
  try {
    const acquired = await registration.adapter.acquire({
      ...input,
      onSpawned: async (process) => {
        if (route.acquisition) {
          route.acquisition.process = process
        }
        await input.onSpawned?.(process)
      }
    })
    if (route.acquisition) {
      route.acquisition.process = acquired.process
    }
    if (isClosed()) {
      throw new Error('structured session adapter router is closed')
    }
    route.state = 'live'
    return acquired
  } catch (error) {
    if (
      routes.get(input.identity.sessionId) === route &&
      !registration.adapter.hasOwnedAcquisition?.(input.identity.sessionId)
    ) {
      routes.delete(input.identity.sessionId)
    }
    throw error
  }
}

/** Releases only the actual routed acquisition, retaining its observed exit until acknowledged. */
export async function releaseSessionRoute(
  input: { sessionId: string },
  routes: Map<string, SessionRoute>,
  adapters: () => StructuredAgentSessionAdapter[]
): Promise<boolean> {
  const route = routes.get(input.sessionId)
  if (route) {
    if (
      route.state !== 'stopped' &&
      route.state !== 'kill-delivered' &&
      !route.registration.adapter.hasOwnedAcquisition?.(input.sessionId)
    ) {
      if (routes.get(input.sessionId) === route) {
        routes.delete(input.sessionId)
      }
      return false
    }
    try {
      return await stopSessionRoute(route, () =>
        route.registration.adapter.releaseAcquisition?.(input)
      )
    } catch (error) {
      if (
        routes.get(input.sessionId) === route &&
        route.state !== 'stopped' &&
        route.state !== 'kill-delivered' &&
        !route.registration.adapter.hasOwnedAcquisition?.(input.sessionId)
      ) {
        routes.delete(input.sessionId)
      }
      throw error
    }
  }
  let released = false
  for (const candidate of adapters()) {
    released = (await candidate.releaseAcquisition?.(input)) === true || released
  }
  return released
}

/** Retain the terminal writer evidence until the host durably acknowledges release. */
export async function stopSessionRoute(
  route: SessionRoute,
  stop: () => Promise<boolean> | undefined
): Promise<boolean> {
  if (route.state === 'kill-delivered') {
    throw new AgentSessionAcquisitionRootExitObservedError(
      new Error('provider writer killed'),
      'kill-delivered'
    )
  }
  if (route.state === 'stopped') {
    return true
  }
  let exitReport: Error | undefined
  const stopped = await stopAgentSessionProviderRoot(
    () => stop() ?? Promise.resolve(false),
    (error) => {
      exitReport = error
    }
  )
  if (stopped) {
    route.state = stopped === 'kill-delivered' ? stopped : 'stopped'
  }
  if (exitReport) {
    throw exitReport
  }
  return !!stopped
}

export function routeSupportsTurnInterrupt(
  adapter: StructuredAgentSessionAdapter | undefined,
  sessionId: string,
  agent?: string
): boolean {
  if (!adapter?.interruptTurn) {
    return false
  }
  return adapter.supportsTurnInterrupt?.(sessionId, agent) ?? true
}

export function routeInterruptTurn(
  adapter: StructuredAgentSessionAdapter | null,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['interruptTurn']>>[0]
): ReturnType<NonNullable<StructuredAgentSessionAdapter['interruptTurn']>> {
  return (
    adapter?.interruptTurn?.(input) ??
    Promise.resolve({ cancelled: false, refusal: { turnNotRunning: true } })
  )
}

export function fanOutAdapterSubscription<T>(
  items: readonly T[],
  subscribe: (item: T) => (() => void) | undefined
): () => void {
  const stops = items.flatMap((item) => {
    const stop = subscribe(item)
    return stop ? [stop] : []
  })
  return () => stops.forEach((stop) => stop())
}

export function routedAtRestCommands(
  agents: () => StructuredAgentRegistry,
  adapters: () => StructuredAgentSessionAdapter[]
): StructuredAgentSessionAtRestCommands {
  return {
    read: (record) => agents().registration(record.provider)?.adapter.atRestCommands?.read(record),
    snapshot: (record) =>
      agents().registration(record.provider)?.adapter.atRestCommands?.snapshot?.(record) ?? {
        commandsPending: false
      },
    settled: async (record, budgetMs, independent) => {
      const source = agents().registration(record.provider)?.adapter.atRestCommands
      return source?.settled ? source.settled(record, budgetMs, independent) : source?.read(record)
    },
    onChange: (listener) =>
      fanOutAdapterSubscription(adapters(), (adapter) => adapter.atRestCommands?.onChange(listener))
  }
}

export function acknowledgeSessionRouteRelease(
  routes: Map<string, SessionRoute>,
  stoppedAcquisition: (sessionId: string) => StructuredAgentSessionAcquisitionReceipt | undefined,
  sessionId: string,
  acquisition?: StructuredAgentSessionAcquisitionReceipt
): void {
  if (!acquisition || stoppedAcquisition(sessionId) === acquisition) {
    routes.get(sessionId)?.registration.adapter.acknowledgeSessionRelease?.(sessionId, acquisition)
    routes.delete(sessionId)
  }
}
