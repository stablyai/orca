import { createListenerSet } from '#shared/collections/listener-set'
import { ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'

type RuntimeClientEventBusDeps = {
  makeTitleGateKey: (rawTitle: string, normalizedTitle: string) => string
  onConsumerAvailabilityChanged: () => void
}

/** Which workspaces' terminal events a listener hears: the host's (the owner's window, sidebar,
 *  notifications and devices; the default), every workspace's, or those a predicate names. A
 *  teammate's own terminal's events name their own workspace (`person:`). */
export type ClientEventTabLists = 'host' | 'every' | ((list: string) => boolean)

export class RuntimeClientEventBus {
  private readonly listeners = new Set<(event: RuntimeClientEvent) => void>()
  private readonly excludedTerminalSideEffectListeners = new Set<
    (event: RuntimeClientEvent) => void
  >()
  private readonly tabListsByListener = new Map<
    (event: RuntimeClientEvent) => void,
    ClientEventTabLists
  >()
  private readonly titleGateKeysByListener = new Map<
    (event: RuntimeClientEvent) => void,
    Map<string, string>
  >()

  /** The listeners that are a connected client's stream, not this process's own. */
  private readonly clientStreams = new Set<(event: RuntimeClientEvent) => void>()
  private readonly clientJoined = createListenerSet()
  /** Runs after each client's stream starts listening. */
  readonly onClientJoined = this.clientJoined.subscribe

  constructor(private readonly deps: RuntimeClientEventBusDeps) {}

  hasClients(): boolean {
    return this.clientStreams.size > 0
  }

  on(
    listener: (event: RuntimeClientEvent) => void,
    options?: {
      consumesTerminalSideEffects?: boolean
      tabLists?: ClientEventTabLists
      clientStream?: boolean
    }
  ): () => void {
    this.listeners.add(listener)
    this.tabListsByListener.set(listener, options?.tabLists ?? 'host')
    if (options?.consumesTerminalSideEffects === false) {
      this.excludedTerminalSideEffectListeners.add(listener)
    } else {
      this.titleGateKeysByListener.set(listener, new Map())
    }
    this.deps.onConsumerAvailabilityChanged()
    if (options?.clientStream) {
      this.clientStreams.add(listener)
      this.clientJoined.notify()
    }
    return () => {
      this.listeners.delete(listener)
      this.clientStreams.delete(listener)
      this.tabListsByListener.delete(listener)
      this.excludedTerminalSideEffectListeners.delete(listener)
      this.titleGateKeysByListener.delete(listener)
      this.deps.onConsumerAvailabilityChanged()
    }
  }

  countTerminalSideEffectConsumers(): number {
    return this.listeners.size - this.excludedTerminalSideEffectListeners.size
  }

  /** Whether a listener taking `lists` hears an event, as `emit` delivers it; for a replay of
   *  earlier events to one listener. */
  hears(event: RuntimeClientEvent, lists: ClientEventTabLists = 'host'): boolean {
    const list = terminalEventWorkspace(event)
    return list === undefined || hearsTabList(lists, list)
  }

  emit(event: RuntimeClientEvent): void {
    const list = terminalEventWorkspace(event)
    notifyRuntimeListeners(
      this.listeners,
      (listener) => {
        if (list !== undefined && !hearsTabList(this.tabListsByListener.get(listener), list)) {
          return
        }
        if (event.type !== 'terminalSideEffects') {
          listener(event)
          return
        }
        const filtered = this.filterTerminalSideEffects(listener, event)
        if (filtered) {
          listener(filtered)
        }
      },
      'client-event'
    )
  }

  clearPtyTitleGate(ptyId: string): void {
    for (const titleGateKeys of this.titleGateKeysByListener.values()) {
      titleGateKeys.delete(ptyId)
    }
  }

  private filterTerminalSideEffects(
    listener: (event: RuntimeClientEvent) => void,
    event: Extract<RuntimeClientEvent, { type: 'terminalSideEffects' }>
  ): Extract<RuntimeClientEvent, { type: 'terminalSideEffects' }> | null {
    const titleGateKeys = this.titleGateKeysByListener.get(listener)
    if (!titleGateKeys) {
      return null
    }
    const facts = event.batch.facts.filter((fact) => {
      if (fact.kind !== 'title') {
        return true
      }
      const gateKey = this.deps.makeTitleGateKey(fact.rawTitle, fact.normalizedTitle)
      if (titleGateKeys.get(event.batch.ptyId) === gateKey) {
        return false
      }
      titleGateKeys.set(event.batch.ptyId, gateKey)
      return true
    })
    if (facts.length === 0) {
      return null
    }
    return facts.length === event.batch.facts.length
      ? event
      : { ...event, batch: { ...event.batch, facts } }
  }
}

/** The workspace a terminal's event names, which its terminal is filed under (`ptyWorkspaceOf`):
 *  null when unknown, undefined for an event about no terminal. */
function terminalEventWorkspace(event: RuntimeClientEvent): string | null | undefined {
  if (event.type === 'terminalSideEffects') {
    return event.batch.worktreeId ?? ptyWorkspaceOf(event.batch.ptyId)
  }
  return event.type === 'worktreeTerminalSleepState' || event.type === 'terminalAgentAttention'
    ? event.worktreeId
    : undefined
}

// A terminal no one can place is no list's: only a listener taking every list hears it.
function hearsTabList(lists: ClientEventTabLists | undefined, list: string | null): boolean {
  if (lists === 'every') {
    return true
  }
  if (list === null) {
    return false
  }
  return lists === undefined || lists === 'host' ? windowOwns(list) : lists(list)
}
