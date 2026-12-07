/** Hosts without a local window (or callers using `--on-client`) ask a connected desktop or mobile client to focus a terminal. */
import { randomUUID } from 'node:crypto'
import type {
  TerminalClientFocusRequestEvent,
  TerminalClientFocusResultParams,
  TerminalClientFocusTarget
} from '../../../../shared/terminal/client-focus/terminal-client-focus-protocol'
import {
  listeningClients,
  type ClientAskListenerOwner
} from '../../orchestration/federation/client-asks/client-ask-listeners'

const DEFAULT_FOCUS_TIMEOUT_MS = 10_000

export type TerminalClientFocusSubscriber = {
  pairedDeviceId: string
  pairedDeviceName?: string | null
  clientKind: 'runtime' | 'mobile'
  emit: (event: TerminalClientFocusRequestEvent) => void
}

export type TerminalClientFocusRuntime = Partial<ClientAskListenerOwner> & {
  getRuntimeId(): string
  getPairedDeviceName?(pairedDeviceId: string): string | null
}

type PendingFocusAnswer = {
  pairedDeviceId: string
  onAnswer: (navigated: boolean) => boolean
  onDisconnect: () => void
}

export type TerminalClientFocusOutcome = {
  navigated: boolean
  client: string
}

function makeCodedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function isClientAskListenerOwner(
  runtime: TerminalClientFocusRuntime
): runtime is TerminalClientFocusRuntime & ClientAskListenerOwner {
  return typeof runtime.getOrchestrationDb === 'function'
}

export class TerminalClientFocusRegistry {
  private readonly subscribers = new Set<TerminalClientFocusSubscriber>()
  private readonly subscribersByDevice = new Map<string, Set<TerminalClientFocusSubscriber>>()
  private readonly pending = new Map<string, PendingFocusAnswer>()

  constructor(private readonly options: { timeoutMs?: number } = {}) {}

  /** Registers an active `runtime.clientEvents` stream for a paired desktop or mobile client. */
  register(input: TerminalClientFocusSubscriber): () => void {
    const subscriber = { ...input }
    this.subscribers.add(subscriber)
    let group = this.subscribersByDevice.get(subscriber.pairedDeviceId)
    if (!group) {
      group = new Set<TerminalClientFocusSubscriber>()
      this.subscribersByDevice.set(subscriber.pairedDeviceId, group)
    }
    group.add(subscriber)
    return () => {
      if (!this.subscribers.delete(subscriber)) {
        return
      }
      const current = this.subscribersByDevice.get(subscriber.pairedDeviceId)
      current?.delete(subscriber)
      if (current && current.size > 0) {
        return
      }
      this.subscribersByDevice.delete(subscriber.pairedDeviceId)
      for (const answer of this.pending.values()) {
        if (answer.pairedDeviceId === subscriber.pairedDeviceId) {
          answer.onDisconnect()
        }
      }
    }
  }

  /** Settles an in-flight focus request; only the asked paired device may answer it. */
  settle(caller: { pairedDeviceId: string }, result: TerminalClientFocusResultParams): boolean {
    const answer = this.pending.get(result.requestId)
    if (!answer || answer.pairedDeviceId !== caller.pairedDeviceId) {
      return false
    }
    return answer.onAnswer(result.navigated)
  }

  /** Resolves `--on-client <selector>` to one connected paired device by deviceId, installationId, or name. */
  resolveDevice(
    runtime: TerminalClientFocusRuntime,
    selector: string
  ): { pairedDeviceId: string; clientName: string } {
    const trimmed = selector.trim()
    if (!trimmed) {
      throw makeCodedError('invalid_argument', 'Missing --on-client client.')
    }
    const lowered = trimmed.toLowerCase()
    const askMatches = isClientAskListenerOwner(runtime) ? listeningClients(runtime, trimmed) : []
    const askNameByDeviceId = new Map<string, string>()
    for (const listener of askMatches) {
      askNameByDeviceId.set(listener.deviceId, listener.name)
    }

    const matchedIds: string[] = []
    const subscriberNameByDeviceId = new Map<string, string>()
    for (const [pairedDeviceId, group] of this.subscribersByDevice.entries()) {
      let subscriberName: string | null = null
      for (const subscriber of group) {
        const candidate = subscriber.pairedDeviceName?.trim()
        if (candidate) {
          subscriberName = candidate
          break
        }
      }
      if (subscriberName) {
        subscriberNameByDeviceId.set(pairedDeviceId, subscriberName)
      }
      const deviceName =
        subscriberName ?? runtime.getPairedDeviceName?.(pairedDeviceId)?.trim() ?? null
      const matches =
        pairedDeviceId === trimmed ||
        askNameByDeviceId.has(pairedDeviceId) ||
        (deviceName !== null && deviceName.toLowerCase() === lowered)
      if (matches) {
        matchedIds.push(pairedDeviceId)
      }
    }

    if (matchedIds.length === 0) {
      throw makeCodedError(
        'remote_runtime_unavailable',
        `${trimmed} is offline: no matching Orca client with terminal focus support is connected right now.`
      )
    }
    if (matchedIds.length > 1) {
      throw makeCodedError(
        'invalid_argument',
        `Multiple connected clients match ${trimmed}. Pass a specific client ID instead.`
      )
    }
    const pairedDeviceId = matchedIds[0]!
    const clientName =
      askNameByDeviceId.get(pairedDeviceId) ??
      subscriberNameByDeviceId.get(pairedDeviceId) ??
      runtime.getPairedDeviceName?.(pairedDeviceId)?.trim() ??
      pairedDeviceId
    return { pairedDeviceId, clientName }
  }

  /** Sends a targeted focus request to one connected client and awaits confirmation. */
  async requestFocus(
    runtime: TerminalClientFocusRuntime,
    selector: string,
    target: TerminalClientFocusTarget,
    timeoutMs: number = this.options.timeoutMs ?? DEFAULT_FOCUS_TIMEOUT_MS
  ): Promise<TerminalClientFocusOutcome> {
    const { pairedDeviceId, clientName } = this.resolveDevice(runtime, selector)
    const requestId = randomUUID()
    const navigated = await new Promise<boolean>((resolve) => {
      let settled = false
      let dispatching = true
      let deliveredCount = 0
      let falseAnswers = 0
      const timer = setTimeout(() => finish(false), timeoutMs)
      const finish = (value: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        this.pending.delete(requestId)
        resolve(value)
      }
      this.pending.set(requestId, {
        pairedDeviceId,
        onAnswer: (value) => {
          if (settled) {
            return false
          }
          if (value) {
            finish(true)
            return true
          }
          falseAnswers += 1
          if (!dispatching && falseAnswers >= deliveredCount) {
            finish(false)
          }
          return true
        },
        onDisconnect: () => finish(false)
      })
      for (const subscriber of this.subscribersByDevice.get(pairedDeviceId) ?? []) {
        if (settled) {
          break
        }
        try {
          subscriber.emit({ type: 'terminalFocusRequested', requestId, target })
          deliveredCount += 1
        } catch {
          // That socket is gone; its cleanup unregisters it.
        }
      }
      dispatching = false
      if (deliveredCount === 0 || falseAnswers >= deliveredCount) {
        finish(false)
      }
    })
    return { navigated, client: clientName }
  }
}

const registries = new WeakMap<object, TerminalClientFocusRegistry>()

export function getTerminalClientFocusRegistry(runtime: {
  getRuntimeId(): string
}): TerminalClientFocusRegistry {
  let registry = registries.get(runtime)
  if (!registry) {
    registry = new TerminalClientFocusRegistry()
    registries.set(runtime, registry)
  }
  return registry
}
