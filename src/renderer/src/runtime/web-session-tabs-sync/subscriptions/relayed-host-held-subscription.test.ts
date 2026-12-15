// The hold around a session.tabs stream on a relayed WSL host that its machine stopped idle: what it
// subscribes, drops and reports once the host wakes, whether the stream is still wanted or not.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { WindowVisibilitySubscriptionSpec } from '../../rpc/subscriptions/window-visibility-subscription-parking'
import { holdWhileRelayedHostAsleep } from './relayed-host-held-subscription'

// Whether a person just acted on this host: the subscribe then carries their wake.
const gesture = vi.hoisted(() => ({ active: false }))
vi.mock('../../rpc/calls/runtime-rpc-background-read', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasRecentUserGestureFor: () => gesture.active
}))

const RELAYED = 'relayed-wsl:desk-pc:wsl%3AUbuntu'

function setAsleep(idle: boolean): void {
  const view: RelayedWslHostView = {
    environmentId: RELAYED,
    pairedEnvironmentId: 'desk-pc',
    pairedName: 'Desk PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready',
    ...(idle ? { idle: true as const } : {})
  }
  setRelayedWslHosts([view])
}

type Handle = { unsubscribe: () => void }

/** A spec whose subscribe answers when the test says, with handlers to watch. */
function deferredSpec() {
  const answers: { resolve: (handle: Handle) => void; reject: (error: unknown) => void }[] = []
  const spec = {
    subscribe: vi.fn(
      () =>
        new Promise<Handle>((resolve, reject) => {
          answers.push({ resolve, reject })
        })
    ),
    onSubscribeError: vi.fn(),
    onUnsubscribeError: vi.fn()
  } satisfies WindowVisibilitySubscriptionSpec
  return { spec, answers }
}

function context() {
  return { visibilityGeneration: 0, ended: vi.fn() }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  setRelayedWslHosts([])
  gesture.active = false
})

describe('holdWhileRelayedHostAsleep', () => {
  it('subscribes once when unparked after the host woke while the stream was parked', async () => {
    setAsleep(true)
    const { spec } = deferredSpec()
    const held = holdWhileRelayedHostAsleep(RELAYED, spec).subscribe
    const parked = await held(() => true, context())
    // The window parks: the hold goes, so the wake below starts nothing.
    parked.unsubscribe()
    setAsleep(false)
    await flush()
    expect(spec.subscribe).not.toHaveBeenCalled()

    // Unparked: the host is awake now, so it subscribes at once, and only once.
    void held(() => true, context())
    await flush()
    expect(spec.subscribe).toHaveBeenCalledTimes(1)
  })

  it('reports a refused subscribe after the wake and hands it back to the backoff', async () => {
    setAsleep(true)
    const { spec, answers } = deferredSpec()
    const ctx = context()
    await holdWhileRelayedHostAsleep(RELAYED, spec).subscribe(() => true, ctx)
    setAsleep(false)
    await flush()
    const refusal = new Error('refused')
    answers[0]?.reject(refusal)
    await flush()

    expect(spec.onSubscribeError).toHaveBeenCalledWith(refusal)
    expect(ctx.ended).toHaveBeenCalledTimes(1)
  })

  it('drops a subscribe that lands after the stream was released, reporting a throw', async () => {
    setAsleep(true)
    const { spec, answers } = deferredSpec()
    const ctx = context()
    const handle = await holdWhileRelayedHostAsleep(RELAYED, spec).subscribe(() => true, ctx)
    setAsleep(false)
    await flush()
    handle.unsubscribe()
    const failure = new Error('socket gone')
    const late = {
      unsubscribe: vi.fn(() => {
        throw failure
      })
    }
    answers[0]?.resolve(late)
    await flush()

    expect(late.unsubscribe).toHaveBeenCalledTimes(1)
    expect(spec.onUnsubscribeError).toHaveBeenCalledWith(failure)
    expect(ctx.ended).not.toHaveBeenCalled()
  })

  it('unsubscribes the stream it opened after the wake when released', async () => {
    setAsleep(true)
    const { spec, answers } = deferredSpec()
    const handle = await holdWhileRelayedHostAsleep(RELAYED, spec).subscribe(() => true, context())
    setAsleep(false)
    await flush()
    const inner = { unsubscribe: vi.fn() }
    answers[0]?.resolve(inner)
    await flush()
    expect(inner.unsubscribe).not.toHaveBeenCalled()

    handle.unsubscribe()
    expect(inner.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it("calls a person's subscribe through on a sleeping host, so its wake reaches it; holds a passive one", async () => {
    setAsleep(true)
    const { spec } = deferredSpec()
    const held = holdWhileRelayedHostAsleep(RELAYED, spec).subscribe
    void held(() => true, context())
    await flush()
    expect(spec.subscribe).not.toHaveBeenCalled()

    gesture.active = true
    void held(() => true, context())
    await flush()
    expect(spec.subscribe).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when released on the tick the host wakes', async () => {
    setAsleep(true)
    const { spec } = deferredSpec()
    const handle = await holdWhileRelayedHostAsleep(RELAYED, spec).subscribe(() => true, context())
    setAsleep(false)
    handle.unsubscribe()
    await flush()
    expect(spec.subscribe).not.toHaveBeenCalled()
  })
})
