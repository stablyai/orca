import { isTerminalForegroundObservation } from '../../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'

/** The process in front of a PTY when a program turned mode 2031 on: the only one owed its ?997 reports. */
export type Mode2031Subscriber = {
  ptyIncarnationId: string
  foregroundKind: 'shell' | 'non-shell'
  processName: string | null
  foregroundPgid?: number
}

/** A fresh, observed foreground read for this PTY, or null where the host could not say. */
export function mode2031SubscriberFromObservation(
  ptyId: string,
  observation: unknown
): Mode2031Subscriber | null {
  if (
    !isTerminalForegroundObservation(observation) ||
    observation.ptyId !== ptyId ||
    observation.verdict !== 'observed'
  ) {
    return null
  }
  return {
    ptyIncarnationId: observation.ptyIncarnationId,
    foregroundKind: observation.foregroundKind,
    processName: observation.processName,
    ...(observation.foregroundPgid !== undefined
      ? { foregroundPgid: observation.foregroundPgid }
      : {})
  }
}

/** The same process group when both reads name one (a child the program runs stays in it); otherwise the same program. */
export function isSameMode2031Subscriber(a: Mode2031Subscriber, b: Mode2031Subscriber): boolean {
  if (a.ptyIncarnationId !== b.ptyIncarnationId) {
    return false
  }
  if (a.foregroundPgid !== undefined && b.foregroundPgid !== undefined) {
    return a.foregroundPgid === b.foregroundPgid
  }
  return a.foregroundKind === b.foregroundKind && a.processName === b.processName
}

/** A fresh read of who is in front. SSH relays and daemons before PTY_FOREGROUND_OBSERVATION_PROTOCOL_VERSION
 *  cannot say, so their subscriptions keep today's behavior. */
export async function readMode2031Subscriber(
  controller: Pick<RuntimePtyController, 'inspectProcess' | 'supportsForegroundObservation'> | null,
  ptyId: string
): Promise<Mode2031Subscriber | null> {
  if (!controller?.inspectProcess || controller.supportsForegroundObservation?.(ptyId) !== true) {
    return null
  }
  const inspection = await controller.inspectProcess(ptyId, { foregroundOnly: true })
  return mode2031SubscriberFromObservation(ptyId, inspection.foregroundObservation)
}

/** Mode 2031 for main's model, behind the bytes already queued so DECRQM answers in parse order up to here.
 *  Set directly, not written: bytes would break an escape the stream left unfinished, and later bytes still win. */
export function setHeadlessMode2031(
  state: RuntimeHeadlessTerminal | undefined,
  subscribed: boolean
): void {
  if (!state) {
    return
  }
  state.writeChain = state.writeChain
    .then(() => state.emulator.setColorSchemeUpdatesMode(subscribed))
    .catch(() => {})
}

type Mode2031SubscriberWatchDeps = {
  /** Null where the host cannot observe the foreground (SSH relays, older daemons): those subscriptions never retire here. */
  readForeground: (ptyId: string) => Promise<Mode2031Subscriber | null>
  retire: (ptyId: string) => void
}

/**
 * A program killed without DECRST 2031 would leave the subscription behind, and the next theme flip would type
 * ?997 into the shell that took the foreground back. The watch records who subscribed and retires the
 * subscription once a fresh read after a foreground change shows someone else in front.
 */
export class Mode2031SubscriberWatch {
  private readonly subscriptions = new Map<
    string,
    { subscriber: Promise<Mode2031Subscriber | null> }
  >()

  constructor(private readonly deps: Mode2031SubscriberWatchDeps) {}

  /** DECSET 2031 comes from the program in front; a repeat reads again, since another program may have taken over. */
  noteSubscribed(ptyId: string): void {
    this.subscriptions.set(ptyId, { subscriber: this.read(ptyId) })
  }

  /** A restarted main learns of a standing subscription without having seen who made it. Whoever is in front is
   *  taken for the subscriber, except a shell: that is what a subscriber killed during the restart leaves behind. */
  noteRestored(ptyId: string): void {
    const subscription = { subscriber: this.read(ptyId) }
    this.subscriptions.set(ptyId, subscription)
    void subscription.subscriber.then((current) => {
      if (current?.foregroundKind === 'shell' && this.subscriptions.get(ptyId) === subscription) {
        this.subscriptions.delete(ptyId)
        this.deps.retire(ptyId)
      }
    })
  }

  forget(ptyId: string): void {
    this.subscriptions.delete(ptyId)
  }

  /** After a sign the foreground moved. Keeps the subscription when either read is unobservable or the subscriber is still in front. */
  async recheck(ptyId: string): Promise<void> {
    const subscription = this.subscriptions.get(ptyId)
    if (!subscription) {
      return
    }
    const [subscriber, current] = await Promise.all([subscription.subscriber, this.read(ptyId)])
    // A newer DECSET or DECRST, or the PTY's end, replaced what this read was judging.
    if (
      this.subscriptions.get(ptyId) !== subscription ||
      !subscriber ||
      !current ||
      isSameMode2031Subscriber(subscriber, current)
    ) {
      return
    }
    this.subscriptions.delete(ptyId)
    this.deps.retire(ptyId)
  }

  private read(ptyId: string): Promise<Mode2031Subscriber | null> {
    return this.deps.readForeground(ptyId).catch(() => null)
  }
}
