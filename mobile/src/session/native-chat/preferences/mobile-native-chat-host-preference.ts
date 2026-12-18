import {
  botQueueFollowUpsRead,
  nativeChatCiResultLinesRead,
  nativeChatQueueFollowUpsRead
} from './mobile-native-chat-host-preference-operations'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  subscribeSharedClientEvents,
  type SharedClientEvent
} from '../../../transport/connection/shared-client-events'
import { hostReadClient } from '../../../query/host-read-client'
import { invalidateHostSettingsCache } from '../../../query/host-settings-query'
import { nativeChatQueueFollowUps } from '../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'

/** A desktop chat setting the host pushes live: its read, its change event and its ready-snapshot field. */
export type MobileNativeChatHostPreferenceKind = {
  read:
    | typeof botQueueFollowUpsRead
    | typeof nativeChatQueueFollowUpsRead
    | typeof nativeChatCiResultLinesRead
  changed: (event: SharedClientEvent) => unknown
  snapshotKey: 'botQueueFollowUps' | 'nativeChatQueueFollowUps' | 'nativeChatCiResultLines'
  /** What the phone uses while this host hasn't reported the value. */
  unreported: boolean
}

export const BOT_FOLLOW_UPS_PREFERENCE: MobileNativeChatHostPreferenceKind = {
  read: botQueueFollowUpsRead,
  changed: (event) =>
    event.type === 'botQueueFollowUpsChanged' ? event.queueFollowUps : undefined,
  snapshotKey: 'botQueueFollowUps',
  unreported: true
}

export const QUEUE_FOLLOW_UPS_PREFERENCE: MobileNativeChatHostPreferenceKind = {
  read: nativeChatQueueFollowUpsRead,
  changed: (event) =>
    event.type === 'nativeChatQueueFollowUpsChanged' ? event.queueFollowUps : undefined,
  snapshotKey: 'nativeChatQueueFollowUps',
  unreported: nativeChatQueueFollowUps(null)
}

// Hidden until this desktop reports it, so an older desktop shows no CI lines.
export const CI_RESULT_LINES_PREFERENCE: MobileNativeChatHostPreferenceKind = {
  read: nativeChatCiResultLinesRead,
  changed: (event) =>
    event.type === 'nativeChatCiResultLinesChanged' ? event.ciResultLines : undefined,
  snapshotKey: 'nativeChatCiResultLines',
  unreported: false
}

const projections = new WeakMap<
  RpcClient,
  Map<MobileNativeChatHostPreferenceKind, MobileNativeChatHostPreference>
>()

/** The connection owns one live value per host preference, shared by every mounted chat. */
export function mobileNativeChatHostPreference(
  client: RpcClient,
  kind: MobileNativeChatHostPreferenceKind
): MobileNativeChatHostPreference {
  let byKind = projections.get(client)
  if (!byKind) {
    byKind = new Map()
    projections.set(client, byKind)
  }
  let projection = byKind.get(kind)
  if (!projection) {
    projection = new MobileNativeChatHostPreference(client, kind)
    byKind.set(kind, projection)
  }
  return projection
}

class MobileNativeChatHostPreference {
  private value: boolean | null = null
  private readonly listeners = new Set<() => void>()
  private readonly reportListeners = new Set<() => void>()
  private readonly unverifiedListeners = new Set<() => void>()
  private stopState?: () => void
  private stopStream?: () => void
  private readVersion = 0
  private connectionVersion = 0
  // The rank of the newest report that landed; see beginAnswer. Events rank on arrival.
  private lastReportOrder = 0
  // The newest read or write reply that landed. An event may carry a value sampled before a write
  // it arrives after, so only an answer can verify a write.
  private lastAnswer = { order: 0, version: 0, generation: 0 }
  // A write no report has confirmed yet; kept here so a reopened editor stays locked.
  private unverifiedWrite: (() => boolean) | null = null
  private pendingWrites = 0
  // Nothing orders a read sent now after a write in flight, so it waits for the write's reply.
  private readAfterWrites: (() => void) | null = null

  constructor(
    private readonly client: RpcClient,
    private readonly kind: MobileNativeChatHostPreferenceKind
  ) {}

  getSnapshot = (): boolean => this.value ?? this.kind.unreported
  getReportedSnapshot = (): boolean | null => this.value

  /** Hears every host report, including ones that match the stored value. Needs a live subscriber. */
  onReport = (listener: () => void): (() => void) => {
    this.reportListeners.add(listener)
    return () => this.reportListeners.delete(listener)
  }

  /**
   * Starts an answer, ranked by the newest moment its value is known to be current: a read from
   * when it is sent (a cache may serve it), a write's reply from its arrival (the host builds it
   * after applying the write, behind every report it sent earlier). It lands only on this
   * connection and only if no later-ranked report landed first. Returns whether the value shown
   * is now that answer or a later report, not a value from before it.
   */
  beginAnswer = (kind: 'read' | 'write'): ((value: boolean) => boolean) => {
    const connectionVersion = this.connectionVersion
    const generation = this.client.getGeneration?.() ?? 0
    const sent = ++this.readVersion
    return (value) => {
      const order = kind === 'write' ? ++this.readVersion : sent
      if (
        this.listeners.size > 0 &&
        connectionVersion === this.connectionVersion &&
        generation === (this.client.getGeneration?.() ?? 0) &&
        this.lastReportOrder < order
      ) {
        this.report(order, value)
        return true
      }
      // An answer sent after this one started shows a value no older than it.
      return this.answeredOnThisConnectionAfter(sent)
    }
  }

  /** Whether a read sent after this call, or a write reply, landed on the current connection; events don't count. */
  answeredSince = (): (() => boolean) => {
    const order = this.readVersion
    return () => this.answeredOnThisConnectionAfter(order)
  }

  /** Holds a write as unverified until an answer sent after it lands; pass `answeredSince()` from its start. */
  holdUnverified = (reportedAfterWrite: () => boolean): void => {
    this.unverifiedWrite = reportedAfterWrite
    this.notifyUnverified()
  }

  private notifyUnverified(): void {
    for (const listener of this.unverifiedListeners) {
      listener()
    }
  }

  /** Counts a write in flight, so an editor reopened meanwhile waits for it; call the result once. */
  beginWrite = (): (() => void) => {
    this.pendingWrites += 1
    this.notifyUnverified()
    let ended = false
    return () => {
      if (!ended) {
        ended = true
        this.pendingWrites -= 1
        const read = this.pendingWrites === 0 ? this.readAfterWrites : null
        if (read) {
          this.readAfterWrites = null
          read()
        }
        this.notifyUnverified()
      }
    }
  }

  isWriting = (): boolean => this.pendingWrites > 0

  /** Hears a write start, end or become unverified, so an editor opened while it was pending locks too. */
  onUnverified = (listener: () => void): (() => void) => {
    this.unverifiedListeners.add(listener)
    return () => this.unverifiedListeners.delete(listener)
  }

  isUnverified = (): boolean => {
    if (this.unverifiedWrite?.()) {
      this.unverifiedWrite = null
    }
    return this.unverifiedWrite !== null
  }

  private answeredOnThisConnectionAfter(order: number): boolean {
    return (
      this.lastAnswer.order > order &&
      this.lastAnswer.version === this.connectionVersion &&
      this.lastAnswer.generation === (this.client.getGeneration?.() ?? 0)
    )
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.stopState = this.client.onStateChange(() => this.connect())
      this.connect()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.connectionVersion += 1
        this.readVersion += 1
        this.stopStream?.()
        this.stopStream = undefined
        this.stopState?.()
        this.stopState = undefined
      }
    }
  }

  private report(order: number, value: boolean | null, answer = true): void {
    this.lastReportOrder = order
    if (answer) {
      this.lastAnswer = {
        order,
        version: this.connectionVersion,
        generation: this.client.getGeneration?.() ?? 0
      }
    }
    for (const listener of this.reportListeners) {
      listener()
    }
    this.publish(value)
  }

  private publish(value: boolean | null): void {
    if (value !== this.value) {
      this.value = value
      for (const listener of this.listeners) {
        listener()
      }
    }
  }

  private connect(): void {
    const connectionVersion = ++this.connectionVersion
    this.readVersion += 1
    this.readAfterWrites = null
    this.stopStream?.()
    this.stopStream = undefined
    const generation = this.client.getGeneration?.() ?? 0
    if (this.client.getState() !== 'connected') {
      return
    }
    const current = (): boolean =>
      connectionVersion === this.connectionVersion &&
      generation === (this.client.getGeneration?.() ?? 0)
    const read = (): void => {
      const version = ++this.readVersion
      void this.kind.read
        .request(hostReadClient(this.client))
        .then((response) => {
          const preference = this.kind.read.interpret(response)
          if (current() && this.lastReportOrder < version && preference.accepted) {
            this.report(version, preference.value)
          }
        })
        .catch(() => {
          // Keep this host's last answer until a change event, or the next connection's ready, repairs it.
        })
    }
    // A read the host answers before applying a write in flight would order after that write's reply.
    const readAfterWrites = (): void => {
      if (this.pendingWrites === 0) {
        read()
        return
      }
      this.readAfterWrites = () => {
        if (current()) {
          invalidateHostSettingsCache(this.client)
          read()
        }
      }
    }
    readAfterWrites()
    this.stopStream = subscribeSharedClientEvents(this.client, (event) => {
      if (!current()) {
        return
      }
      let value: unknown
      if (event.type === 'ready') {
        if ('joined' in event) {
          // The stream was live before this connect's read went out, so that read already covers it.
          return
        }
        const snapshot = event.snapshot
        if (snapshot && typeof snapshot === 'object' && this.kind.snapshotKey in snapshot) {
          value = snapshot[this.kind.snapshotKey]
        } else {
          invalidateHostSettingsCache(this.client)
          readAfterWrites()
          return
        }
      } else {
        value = this.kind.changed(event)
        if (typeof value === 'boolean' || event.type === 'settingsChanged') {
          invalidateHostSettingsCache(this.client)
        }
      }
      if (typeof value === 'boolean') {
        this.report(++this.readVersion, value, false)
      }
    })
  }
}
