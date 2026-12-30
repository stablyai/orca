import type {
  DaemonPtyRouterDataEvent,
  DaemonPtyRouterExitEvent
} from '../../protocol/daemon-pty-router-events'
import { removeDaemonListener } from '../../observability/daemon-listener-registry'
import { emitPtyListeners } from './daemon-pty-listener-emission'
import type {
  PtyBackgroundStreamEvent,
  PtyWriteUnavailableEvent
} from '../../../providers/pty/events'

type Listener<T> = (payload: T) => void

/** Who is listening to this adapter's terminals. */
export class DaemonPtyEventSubscriptions {
  private readonly dataListeners: Listener<DaemonPtyRouterDataEvent>[] = []
  private readonly exitListeners: Listener<DaemonPtyRouterExitEvent>[] = []
  private readonly backgroundStreamListeners: Listener<PtyBackgroundStreamEvent>[] = []
  private readonly writeUnavailableListeners: Listener<PtyWriteUnavailableEvent>[] = []

  private addListener<T>(list: T[], cb: T): () => void {
    list.push(cb)
    return () => removeDaemonListener(list, cb)
  }

  onData = (listener: Listener<DaemonPtyRouterDataEvent>): (() => void) =>
    this.addListener(this.dataListeners, listener)
  onExit = (listener: Listener<DaemonPtyRouterExitEvent>): (() => void) =>
    this.addListener(this.exitListeners, listener)
  onBackgroundStreamEvent = (listener: Listener<PtyBackgroundStreamEvent>): (() => void) =>
    this.addListener(this.backgroundStreamListeners, listener)
  onWriteUnavailable = (listener: Listener<PtyWriteUnavailableEvent>): (() => void) =>
    this.addListener(this.writeUnavailableListeners, listener)

  eachDataListener(emit: (listener: Listener<DaemonPtyRouterDataEvent>) => void): void {
    emitPtyListeners(this.dataListeners, emit)
  }

  /** The caller decides whether one failing listener may keep the rest from hearing the exit. */
  eachExitListener(emit: (listener: Listener<DaemonPtyRouterExitEvent>) => void): void {
    emitPtyListeners(this.exitListeners, emit)
  }

  emitBackgroundStreamEvent(payload: PtyBackgroundStreamEvent): void {
    emitPtyListeners(this.backgroundStreamListeners, (listener) => listener(payload))
  }

  emitWriteUnavailable(event: PtyWriteUnavailableEvent): void {
    emitPtyListeners(this.writeUnavailableListeners, (listener) => {
      try {
        listener(event)
      } catch (error) {
        console.warn('[daemon] Write unavailable listener failed:', error)
      }
    })
  }
}
