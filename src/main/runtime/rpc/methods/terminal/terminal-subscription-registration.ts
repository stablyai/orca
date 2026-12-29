import type { RuntimeEvents } from '../../../events/runtime-events-contract'
import type { PtyHostPart } from '../../../terminal/lifecycle/pty-host-part'
import type { HeadlessScreensPart } from '../../../terminal/output/headless-screens-part'
import type { TerminalViewsPart } from '../../../terminal/view/terminal-views-part'
import { getTerminalInputSequenceLedger } from './terminal-input-sequence-ledger'

type RegistrationRuntime = {
  parts: {
    events: { subscriptions: Pick<RuntimeEvents['subscriptions'], 'registerOwned'> }
    ptyHost: Pick<PtyHostPart, 'subscribeToPtyExit'>
    screens: Pick<HeadlessScreensPart, 'holdHeadlessTerminalThroughExit'>
    views: Pick<
      TerminalViewsPart,
      | 'handleMobileSubscribe'
      | 'handleMobileUnsubscribe'
      | 'getDriver'
      | 'subscribeToDriverChanges'
      | 'canReleaseMobilePresence'
    >
  }
}

/** `ptyExited`: the PTY's exit released the stream, so its last output should still go out. */
export type TerminalSubscriptionTeardown = (release: { ptyExited: boolean }) => void

/** One `terminal.subscribe` request, addressable from admission until it is released. */
export type TerminalSubscriptionRegistration = {
  readonly released: boolean
  /** Set once the watched PTY exits, even while `publishFirstScreen` holds the release back. */
  readonly ptyExited: boolean
  /** Aborted once release has torn everything down. */
  readonly signal: AbortSignal
  /** Runs the stream's teardown on release, or now if the registration was already released. */
  setTeardown(teardown: TerminalSubscriptionTeardown): void
  releaseOnPtyExit(ptyId: string): void
  /** Runs `publish` with a PTY exit's release held until it settles, so the first screen goes out before `end`. */
  publishFirstScreen(publish: () => Promise<void>): Promise<void>
  addMobilePresence(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number } | undefined,
    intent?: 'user'
  ): Promise<void>
  /** Releases and ends the stream. */
  release(): void
  /** Releases without `end`, for a handler about to fail the request instead. */
  releaseSilently(): void
}

export function registerTerminalSubscription({
  runtime,
  subscriptionId,
  connectionId,
  requestId,
  requestSignal,
  emit
}: {
  runtime: RegistrationRuntime
  subscriptionId: string
  connectionId: string | undefined
  /** With `connectionId`, lets `terminal.unsubscribe{requestId}` address this exact request. */
  requestId: string | undefined
  requestSignal: AbortSignal | undefined
  emit: (result: unknown) => void
}): TerminalSubscriptionRegistration {
  const controller = new AbortController()
  let released = false
  let ended = false
  let teardown: TerminalSubscriptionTeardown | null = null
  let ptyExited = false
  let exitPtyId: string | null = null
  let publishingFirstScreen = false
  let stopWatchingExit = (): void => {}
  let presence: { ptyId: string; clientId: string } | null = null
  let leaving = false
  let inputDrain: Promise<void> | undefined
  const presenceOwner = controller.signal

  const end = (): void => {
    if (ended) {
      return
    }
    ended = true
    emit({ type: 'end' })
  }
  const releaseOnce = (): void => {
    // Registry records in-flight cleanup after calling it; latch first against reentrant release.
    if (released) {
      return
    }
    released = true
    requestSignal?.removeEventListener('abort', onRequestAbort)
    try {
      try {
        stopWatchingExit()
        teardown?.({ ptyExited })
      } finally {
        // The latch prevents retries, so teardown failure must still release presence.
        if (presence) {
          try {
            if (
              runtime.parts.views.canReleaseMobilePresence(
                presence.ptyId,
                presence.clientId,
                presenceOwner
              )
            ) {
              runtime.parts.views.handleMobileUnsubscribe(presence.ptyId, presence.clientId)
            }
          } finally {
            getTerminalInputSequenceLedger(runtime).finishLeave(
              presence.ptyId,
              presence.clientId,
              inputDrain
            )
          }
        }
      }
    } finally {
      controller.abort()
    }
  }
  const drainInput = (): Promise<void> | undefined => {
    leaving = true
    if (released || ended || !presence) {
      return
    }
    const { ptyId, clientId } = presence
    if (!runtime.parts.views.canReleaseMobilePresence(ptyId, clientId, presenceOwner)) {
      return
    }
    const ledger = getTerminalInputSequenceLedger(runtime)
    if (!ledger.hasPendingStrict(ptyId, clientId)) {
      return
    }
    const ownership = new AbortController()
    const floor = runtime.parts.views.getDriver(ptyId)
    const stop = runtime.parts.views.subscribeToDriverChanges(ptyId, (next) => {
      if (next !== floor) {
        ownership.abort()
      }
    })
    if (floor.kind !== 'mobile' || floor.clientId !== clientId) {
      ownership.abort()
    }
    inputDrain = ledger.drain(
      ptyId,
      clientId,
      AbortSignal.any([controller.signal, ownership.signal])
    )!
    return inputDrain.finally(stop)
  }
  // Dead sockets provide pre-aborted signals; do not evict a live slot for one.
  const registryEntry = requestSignal?.aborted
    ? null
    : runtime.parts.events.subscriptions.registerOwned(
        subscriptionId,
        () => {
          try {
            releaseOnce()
          } finally {
            end()
          }
        },
        connectionId,
        requestId,
        drainInput
      )
  // Registry release removes the entry and contains teardown errors.
  const release = (): void => registryEntry?.releaseIfCurrent()
  const onRequestAbort = (): void => release()

  const registration: TerminalSubscriptionRegistration = {
    get released() {
      return released
    },
    get ptyExited() {
      return ptyExited
    },
    signal: controller.signal,
    setTeardown(nextTeardown) {
      if (released) {
        nextTeardown({ ptyExited })
        return
      }
      teardown = nextTeardown
    },
    releaseOnPtyExit(ptyId) {
      exitPtyId = ptyId
      const unsubscribe = runtime.parts.ptyHost.subscribeToPtyExit(ptyId, () => {
        ptyExited = true
        if (!publishingFirstScreen) {
          release()
        }
      })
      if (released) {
        // An already-exited PTY releases synchronously before unsubscribe is available.
        unsubscribe()
        return
      }
      stopWatchingExit = unsubscribe
    },
    async publishFirstScreen(publish) {
      // The exit disposes the PTY's model; hold it so publication can still serialize it.
      const releaseModel = exitPtyId
        ? runtime.parts.screens.holdHeadlessTerminalThroughExit(exitPtyId)
        : undefined
      publishingFirstScreen = true
      try {
        await publish()
      } finally {
        publishingFirstScreen = false
        releaseModel?.()
        if (ptyExited) {
          release()
        }
      }
    },
    async addMobilePresence(ptyId, clientId, viewport, intent) {
      if (released) {
        return
      }
      // Release during layout await must undo presence/driver registered before it.
      presence = { ptyId, clientId }
      await runtime.parts.views.handleMobileSubscribe(ptyId, clientId, viewport, {
        intent,
        presenceOwner
      })
      if (
        !released &&
        !leaving &&
        runtime.parts.views.canReleaseMobilePresence(ptyId, clientId, presenceOwner)
      ) {
        getTerminalInputSequenceLedger(runtime).resume(ptyId, clientId)
      }
    },
    release,
    releaseSilently() {
      ended = true
      release()
    }
  }
  if (registryEntry) {
    requestSignal?.addEventListener('abort', onRequestAbort, { once: true })
  } else {
    releaseOnce()
  }
  return registration
}
