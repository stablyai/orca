import {
  ptySessionIdentity,
  type PtyListedSession,
  type PtySessionListing,
  type PtySessionLifecycle
} from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import {
  isOutdatedSessionListing,
  isResourceViewInactive
} from '../../../../../../shared/diagnostics/resource-view-admission'
import { mergePartialPtyListing } from './resource-session-partial-listing'
import { isProvenProcessExit } from '../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  type ResourceSessionInventoryState,
  type ListedIncarnations,
  EMPTY_DAEMON_SESSION_INVENTORY,
  inventoryFromSessions,
  reconcileResourceSessionListing
} from './resource-session-inventory'

const COOLDOWN_MS = 100
// Back-to-back outdated listings mean nonstop churn; past this many the list is reported stale.
const OUTDATED_RETRY_LIMIT = 3
const EXIT_PUBLICATION_MS = 50

/** One request survives view epochs, but only its dispatching epoch may publish it. */
export class ResourceSessionInventoryCache {
  private state: ResourceSessionInventoryState = {
    sessionInventory: EMPTY_DAEMON_SESSION_INVENTORY,
    sessionsError: false,
    rereading: false,
    observedAt: null,
    loading: false
  }
  private listeners = new Set<() => void>()
  private removalListeners = new Map<(identity: string) => void, () => boolean>()
  private known = new Map<string, PtyListedSession>()
  private readonly identitiesByIncarnation: ListedIncarnations = new Map()
  private listing = 0
  // Suppression belongs only to the current listing, never to later authoritative results.
  private tombstones = new Set<string>()
  private epoch = 0
  private active = false
  private rexInventoryUnavailable = false
  private pendingRefresh = false
  private inFlight: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private exitPublicationTimer: ReturnType<typeof setTimeout> | null = null
  private inventoryChanged = false
  private lastStarted = -Infinity
  private outdatedRetries = 0

  constructor(
    private list: () => Promise<PtySessionListing | PtyListedSession[]>,
    private localOnly: boolean
  ) {}

  getSnapshot = () => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  hasSession = (identity: string): boolean => this.known.has(identity)
  subscribeRemoval = (
    listener: (identity: string) => void,
    hasTrackedIdentities: () => boolean
  ): (() => void) => {
    this.removalListeners.set(listener, hasTrackedIdentities)
    return () => this.removalListeners.delete(listener)
  }

  private publish(patch: Partial<typeof this.state>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) {
      listener()
    }
  }

  private publishInventory(patch: Partial<typeof this.state> = {}): void {
    if (this.exitPublicationTimer) {
      clearTimeout(this.exitPublicationTimer)
      this.exitPublicationTimer = null
    }
    this.inventoryChanged = false
    this.publish({
      ...patch,
      sessionInventory: inventoryFromSessions([...this.known.values()])
    })
  }

  setActive(active: boolean): void {
    if (active === this.active) {
      return
    }
    this.active = active
    this.epoch++
    this.pendingRefresh = false
    this.outdatedRetries = 0
    if (!active) {
      if (this.timer) {
        clearTimeout(this.timer)
      }
      this.timer = null
      if (this.state.loading) {
        this.publish({ loading: false })
      }
      return
    }
    if (this.inventoryChanged) {
      this.publishInventory()
    }
    void this.refresh()
  }

  dispose(): void {
    this.setActive(false)
    if (this.exitPublicationTimer) {
      clearTimeout(this.exitPublicationTimer)
      this.exitPublicationTimer = null
    }
  }

  invalidate = (): void => {
    if (this.active) {
      void this.refresh()
    }
  }

  clearError = (): void => {
    if (this.state.sessionsError && !this.rexInventoryUnavailable) {
      this.publish({ sessionsError: false })
    }
  }

  refresh = (): Promise<void> => {
    if (!this.active) {
      return Promise.resolve()
    }
    if (this.inFlight) {
      this.pendingRefresh = true
      return this.inFlight
    }
    if (this.timer) {
      return Promise.resolve()
    }
    const remaining = this.lastStarted + COOLDOWN_MS - Date.now()
    if (remaining > 0) {
      this.timer = setTimeout(() => {
        this.timer = null
        void this.refresh()
      }, remaining)
      return Promise.resolve()
    }
    const epoch = this.epoch
    this.lastStarted = Date.now()
    const request = Promise.resolve()
      .then(() => {
        if (!this.active || epoch !== this.epoch) {
          return null
        }
        return this.list()
      })
      .then((listing) => {
        if (!listing || !this.active || epoch !== this.epoch) {
          return
        }
        const previous = this.known
        const { sessions, rexInventoryUnavailable } = mergePartialPtyListing(listing, previous)
        this.rexInventoryUnavailable = rexInventoryUnavailable === true
        const trackRemovals =
          previous.size > 0 &&
          this.removalListeners.values().some((hasTrackedIdentities) => hasTrackedIdentities())
        const { deduped, unchanged, retained, pendingRefresh } = reconcileResourceSessionListing(
          sessions,
          previous,
          this.identitiesByIncarnation,
          ++this.listing,
          this.tombstones,
          { compareExisting: !this.inventoryChanged, trackRemovals }
        )
        this.pendingRefresh ||= pendingRefresh
        this.outdatedRetries = 0
        const patch = {
          sessionsError: rexInventoryUnavailable === true,
          rereading: false,
          observedAt: Date.now()
        }
        if (unchanged && deduped.size === previous.size) {
          this.publish(patch)
          return
        }
        this.known = deduped
        // A title change or addition never needs to walk the old identities.
        if (trackRemovals && retained < previous.size) {
          for (const identity of previous.keys()) {
            if (!deduped.has(identity)) {
              this.publishRemoval(identity)
            }
          }
        }
        this.publishInventory(patch)
      })
      .catch((error: unknown) => {
        if (!this.active || epoch !== this.epoch || isResourceViewInactive(error)) {
          return
        }
        // A healthy daemon whose answer a spawn or exit outdated: read again, never show it as down.
        if (isOutdatedSessionListing(error) && this.outdatedRetries < OUTDATED_RETRY_LIMIT) {
          this.outdatedRetries += 1
          this.pendingRefresh = true
          if (!this.state.rereading) {
            this.publish({ rereading: true })
          }
          return
        }
        this.outdatedRetries = 0
        this.publish({ sessionsError: true, rereading: false })
      })
      .finally(() => {
        this.tombstones.clear()
        this.inFlight = null
        if (this.active && epoch === this.epoch) {
          this.publish({ loading: false })
        }
        if (this.active && this.pendingRefresh) {
          this.pendingRefresh = false
          void this.refresh()
        }
      })
    this.inFlight = request
    this.publish({ loading: true })
    return request
  }

  spawned(event: PtySessionLifecycle): void {
    if (this.localOnly && event.hostId !== 'local') {
      return
    }
    if (!event.incarnationId || !this.identitiesByIncarnation.has(ptySessionIdentity(event))) {
      this.invalidate()
    }
  }

  exited(event: PtySessionLifecycle & { code: number; ptySourceDisowned?: true }): void {
    if (this.localOnly && event.hostId !== 'local') {
      return
    }
    if (event.ptySourceDisowned || !isProvenProcessExit(event.code)) {
      return
    }
    const identities = this.identitiesByIncarnation.get(ptySessionIdentity(event))?.identities
    if (
      !event.incarnationId &&
      (this.localOnly ||
        (identities &&
          [...identities].some(
            (identity) => this.known.get(identity)?.inventorySourceId !== undefined
          )))
    ) {
      // A legacy exit cannot identify which daemon's same-id process exited.
      this.invalidate()
      return
    }
    this.inventoryChanged =
      this.removeIdentity(event.id, event.incarnationId) || this.inventoryChanged
    if (this.inventoryChanged && !this.exitPublicationTimer) {
      this.exitPublicationTimer = setTimeout(() => {
        this.exitPublicationTimer = null
        this.publishInventory()
      }, EXIT_PUBLICATION_MS)
    }
  }

  private removeIdentity(id: string, incarnationId?: string): boolean {
    const incarnation = ptySessionIdentity({ id, incarnationId })
    const identities = this.identitiesByIncarnation.get(incarnation)?.identities
    if (identities && identities.size > 1) {
      this.invalidate()
      return false
    }
    if (this.inFlight) {
      this.tombstones.add(incarnation)
    }
    const identity = identities?.values().next().value
    this.identitiesByIncarnation.delete(incarnation)
    if (identity === undefined) {
      return false
    }
    const removed = this.known.delete(identity)
    if (removed) {
      this.publishRemoval(identity)
    }
    return removed
  }

  private publishRemoval(identity: string): void {
    for (const listener of this.removalListeners.keys()) {
      listener(identity)
    }
  }

  remove(id: string, incarnationId?: string): void {
    this.inventoryChanged = this.removeIdentity(id, incarnationId) || this.inventoryChanged
    if (this.inventoryChanged) {
      this.publishInventory()
    }
  }

  removeMany(sessions: readonly Pick<PtyListedSession, 'id' | 'incarnationId'>[]): void {
    let changed = false
    for (const session of sessions) {
      changed = this.removeIdentity(session.id, session.incarnationId) || changed
    }
    if (changed || this.inventoryChanged) {
      this.publishInventory()
    }
  }
}
