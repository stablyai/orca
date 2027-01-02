import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RunRow } from '../../db/orchestration-records'
import { dispatchReadsMail } from '../../db/dispatch-mailbox-selection'
import { liveDispatchMailboxes, liveRemoteDispatchMailboxes } from './live-dispatch-mailboxes'

/** A live terminal mail pointers are typed into, keyed by its PTY rather than any window pane. */
export type OrchestrationMailboxTerminal = {
  ptyId: string
  /** The handle the terminal is known by; direct mail and Run coordinators name it. */
  handle: string
  /** Every pane Runs and Dispatches bind it by: two window panes can show one terminal. */
  paneKeys: readonly string[]
  lastAgentStatus: AgentStatus | null
  lastAgentStatusObservedLive: boolean
}

/** An agent at rest or mid-turn takes typed mail: agents queue or steer text sent during a turn. */
export function agentStatusTakesTypedInput(status: AgentStatus | null): boolean {
  return status === 'idle' || status === 'working'
}

export function isMailboxTerminalTakingInput(
  terminal: Pick<OrchestrationMailboxTerminal, 'lastAgentStatus' | 'lastAgentStatusObservedLive'>
): boolean {
  return (
    terminal.lastAgentStatusObservedLive && agentStatusTakesTypedInput(terminal.lastAgentStatus)
  )
}

export type RoutedOrchestrationMailbox = {
  mailboxHandle: string
  types: string[]
}

type DetachedMailboxRoutingPage = {
  mailboxes: RoutedOrchestrationMailbox[]
  hasMore: boolean
}

type OrchestrationMailboxOwnerDependencies = {
  getDb: () => OrchestrationDb | null
  getTerminal: (ptyId: string) => OrchestrationMailboxTerminal | null
  getTerminalProcessIncarnation: (terminalHandle: string) => string | null
  onRoutedMessageTypes: (mailboxHandle: string, types: readonly string[]) => void
  onForeignMailboxRouted: (mailboxHandle: string, messageType: string) => void
}

export class OrchestrationMailboxOwner {
  private readonly pendingDirectReconciliations = new Set<string>()
  private readonly pendingDetachedDirectReconciliations = new Set<string>()

  constructor(private readonly deps: OrchestrationMailboxOwnerDependencies) {}

  resolve(
    terminal: OrchestrationMailboxTerminal,
    requestedMailbox?: string,
    options: {
      requireRequestedMail?: boolean
      routeDirectMail?: boolean
    } = {}
  ): string | null {
    const db = this.deps.getDb()
    if (!db) {
      return null
    }
    const { handle: terminalHandle, paneKeys } = terminal
    const processOf = this.deps.getTerminalProcessIncarnation
    // A helper Run is the default mailbox, but a Dispatch this terminal still works must stay
    // addressable. One it does not hold resolves to null, so its pointer is never typed here.
    if (requestedMailbox?.startsWith('dispatch:')) {
      const owned = liveDispatchMailboxes(db, terminal).find(
        (dispatch) => requestedMailbox === `dispatch:${dispatch.id}`
      )
      return owned
        ? this.resolveDispatchMailbox(
            db,
            terminal,
            owned.id,
            owned.run_id,
            requestedMailbox,
            options
          )
        : liveRemoteDispatchMailboxes(db, terminal, processOf).includes(requestedMailbox)
          ? requestedMailbox
          : null
    }
    // A coordinator of several Runs owns each one's mailbox; unnamed mail goes to its current Run.
    const run =
      requestedMailbox === undefined
        ? this.currentRunBoundToTerminal(db, terminal)
        : this.requestedRunBoundToTerminal(db, terminal, requestedMailbox)
    if (run) {
      return this.resolveRunMailbox(db, terminal, run.id, requestedMailbox, options)
    }

    const dispatch = firstDefined(paneKeys, (paneKey) =>
      db.dispatchLookup.getActiveDispatchForIdentity(terminalHandle, paneKey)
    )
    if (dispatch) {
      const { id, run_id: runId } = dispatch
      return dispatchReadsMail(dispatch)
        ? this.resolveDispatchMailbox(db, terminal, id, runId, requestedMailbox, options)
        : null
    }

    const attached = firstDefined(paneKeys, (paneKey) =>
      db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)
    )
    if (attached) {
      const [remoteMailbox] = liveRemoteDispatchMailboxes(db, terminal, processOf)
      if (
        remoteMailbox === undefined ||
        (options.requireRequestedMail && requestedMailbox === terminalHandle)
      ) {
        return null
      }
      return requestedMailbox ? null : remoteMailbox
    }

    return !requestedMailbox || requestedMailbox === terminalHandle ? terminalHandle : null
  }

  /** The terminal's mailbox, then every other Run or Dispatch it holds that has mail, so an input edge wakes each. */
  resolveAll(terminal: OrchestrationMailboxTerminal): string[] {
    const mailboxHandle = this.resolve(terminal)
    if (!mailboxHandle) {
      return []
    }
    const db = this.deps.getDb()
    // One indexed query for the bound Runs that have mail; a Run without mail has nothing to deliver.
    const runsWithMail = db
      ? terminal.paneKeys
          .flatMap((paneKey) => db.runs.runIdsWithPointerWorkBoundToPane(paneKey))
          .map((id) => `run:${id}`)
      : []
    // A Dispatch this terminal works is a second live inbox beside a helper Run it coordinates.
    const dispatches = db
      ? [
          ...liveDispatchMailboxes(db, terminal).map((dispatch) => `dispatch:${dispatch.id}`),
          ...liveRemoteDispatchMailboxes(db, terminal, this.deps.getTerminalProcessIncarnation)
        ].filter((handle) => handle !== mailboxHandle)
      : []
    const dispatchesWithMail =
      db && dispatches.length > 0 ? db.mailboxPointers.getMailboxesWithPointerWork(dispatches) : []
    return [...new Set([mailboxHandle, ...runsWithMail, ...dispatchesWithMail])]
  }

  private runsBoundToTerminal(db: OrchestrationDb, terminal: OrchestrationMailboxTerminal) {
    return terminal.paneKeys.flatMap((paneKey) => db.runs.runsBoundToPane(paneKey))
  }

  /** The first Run `runsBoundToTerminal` would return, without loading the older ones. */
  private currentRunBoundToTerminal(
    db: OrchestrationDb,
    terminal: OrchestrationMailboxTerminal
  ): RunRow | undefined {
    return firstDefined(terminal.paneKeys, (paneKey) => db.runs.firstRunBoundToPane(paneKey))
  }

  private requestedRunBoundToTerminal(
    db: OrchestrationDb,
    terminal: OrchestrationMailboxTerminal,
    requestedMailbox: string
  ): RunRow | undefined {
    const runs = this.runsBoundToTerminal(db, terminal)
    return runs.find((bound) => requestedMailbox === `run:${bound.id}`) ?? runs[0]
  }

  routeForeignDirectMessages(terminal: OrchestrationMailboxTerminal): RoutedOrchestrationMailbox[] {
    const db = this.deps.getDb()
    if (!db) {
      return []
    }
    const ownerMailbox = this.resolve(terminal, undefined, { routeDirectMail: false })
    const ownerRunId = ownerMailbox?.startsWith('run:')
      ? ownerMailbox.slice('run:'.length)
      : ownerMailbox?.startsWith('dispatch:')
        ? db.dispatches.getDispatchContextById(ownerMailbox.slice('dispatch:'.length))?.run_id
        : undefined
    if (!ownerRunId) {
      return []
    }
    const { foreignDirectMail: mail } = db
    const pages = terminal.paneKeys.map((paneKey) =>
      mail.routeForeignDirectMessagesToOwnedMailboxes(terminal.handle, ownerRunId, paneKey)
    )
    if (pages.some((routed) => routed.hasMore)) {
      this.scheduleDirectReconciliation(terminal)
    }
    return pages.flatMap((routed) => routed?.mailboxes ?? [])
  }

  routeDetachedDirectMessages(directHandle: string, paneKey?: string): DetachedMailboxRoutingPage {
    const mail = this.deps.getDb()?.foreignDirectMail
    const routed = mail?.routeForeignDirectMessagesToOwnedMailboxes(
      directHandle,
      undefined,
      paneKey
    )
    if (routed?.hasMore) {
      this.scheduleDetachedDirectReconciliation(directHandle, paneKey)
    }
    return { mailboxes: routed?.mailboxes ?? [], hasMore: routed?.hasMore ?? false }
  }

  private resolveRunMailbox(
    db: OrchestrationDb,
    terminal: OrchestrationMailboxTerminal,
    runId: string,
    requestedMailbox: string | undefined,
    options: { requireRequestedMail?: boolean; routeDirectMail?: boolean }
  ): string | null {
    const terminalHandle = terminal.handle
    const runMailbox = `run:${runId}`
    if (
      requestedMailbox &&
      requestedMailbox !== terminalHandle &&
      requestedMailbox !== runMailbox
    ) {
      return null
    }
    const hasDirectMail =
      options.routeDirectMail === false
        ? false
        : db.directMail.hasUndeliveredDirectMessageForRun(runId, terminalHandle)
    if (options.requireRequestedMail && requestedMailbox === terminalHandle && !hasDirectMail) {
      return null
    }
    if (hasDirectMail) {
      const routed = db.directMail.routeUnreadDirectMessagesToRunMailbox(runId, terminalHandle)
      this.deps.onRoutedMessageTypes(runMailbox, routed?.types ?? [])
      if (routed?.hasMore) {
        this.scheduleDirectReconciliation(terminal)
      }
    }
    return runMailbox
  }

  private resolveDispatchMailbox(
    db: OrchestrationDb,
    terminal: OrchestrationMailboxTerminal,
    dispatchId: string,
    runId: string,
    requestedMailbox: string | undefined,
    options: { requireRequestedMail?: boolean; routeDirectMail?: boolean }
  ): string | null {
    const terminalHandle = terminal.handle
    const dispatchMailbox = `dispatch:${dispatchId}`
    if (
      requestedMailbox &&
      requestedMailbox !== terminalHandle &&
      requestedMailbox !== dispatchMailbox
    ) {
      return null
    }
    const hasDirectMail =
      options.routeDirectMail === false
        ? false
        : db.directMail.hasUndeliveredDirectMessageForRun(runId, terminalHandle)
    if (options.requireRequestedMail && requestedMailbox === terminalHandle && !hasDirectMail) {
      return null
    }
    if (hasDirectMail) {
      const routed = db.directMail.routeUnreadDirectMessagesToDispatchMailbox(
        dispatchId,
        runId,
        terminalHandle
      )
      this.deps.onRoutedMessageTypes(dispatchMailbox, routed?.types ?? [])
      if (routed?.hasMore) {
        this.scheduleDirectReconciliation(terminal)
      }
    }
    return dispatchMailbox
  }

  private scheduleDirectReconciliation(terminal: OrchestrationMailboxTerminal): void {
    const { ptyId } = terminal
    if (this.pendingDirectReconciliations.has(ptyId)) {
      return
    }
    this.pendingDirectReconciliations.add(ptyId)
    reconcileLater(() => {
      this.pendingDirectReconciliations.delete(ptyId)
      const current = this.deps.getTerminal(ptyId)
      if (!current) {
        return
      }
      for (const routed of this.routeForeignDirectMessages(current)) {
        for (const messageType of routed.types) {
          this.deps.onForeignMailboxRouted(routed.mailboxHandle, messageType)
        }
      }
      this.resolve(current)
    })
  }

  private scheduleDetachedDirectReconciliation(directHandle: string, paneKey?: string): void {
    if (this.pendingDetachedDirectReconciliations.has(directHandle)) {
      return
    }
    this.pendingDetachedDirectReconciliations.add(directHandle)
    reconcileLater(() => {
      this.pendingDetachedDirectReconciliations.delete(directHandle)
      const routed = this.routeDetachedDirectMessages(directHandle, paneKey)
      for (const mailbox of routed.mailboxes) {
        for (const messageType of mailbox.types) {
          this.deps.onForeignMailboxRouted(mailbox.mailboxHandle, messageType)
        }
      }
      if (!routed.hasMore) {
        const mail = this.deps.getDb()?.foreignDirectMail
        for (const messageType of mail?.getUnreadDirectMessageTypes(directHandle) ?? []) {
          this.deps.onForeignMailboxRouted(directHandle, messageType)
        }
      }
    })
  }
}

function reconcileLater(reconcile: () => void): void {
  setImmediate(() => {
    try {
      reconcile()
    } catch {
      // Uncaught here, a full disk would end Orca; the mail stays for its handle's next delivery.
    }
  })
}

function firstDefined<T, R>(items: readonly T[], read: (item: T) => R | undefined): R | undefined {
  for (const item of items) {
    const value = read(item)
    if (value !== undefined) {
      return value
    }
  }
  return undefined
}
