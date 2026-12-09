import { describe, expect, it } from 'vitest'
import { reduceTerminalFrameHeightRefit } from '../../viewport/terminal-viewport-refit-state'
import {
  runTerminalViewportFitPass,
  TerminalViewportResubscribeBudget,
  type TerminalViewportFitPassArgs
} from './mobile-terminal-viewport-resubscribe'

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const noop = () => {}

function makeFitArgs(overrides: Partial<TerminalViewportFitPassArgs>): TerminalViewportFitPassArgs {
  return {
    handle: 'pty-1',
    seq: 1,
    hostCols: 120,
    hostRows: 40,
    displayMode: 'phone',
    sentViewport: null,
    clientId: 'phone-1',
    budget: new TerminalViewportResubscribeBudget(),
    diagnostics: {
      streamResubscribing: noop,
      streamResubscribeHeld: noop,
      streamResubscribeExhausted: noop
    },
    viewportRef: { current: null },
    viewportMeasuredRef: { current: false },
    subscribeSeqRef: { current: new Map([['pty-1', 1]]) },
    terminalUnsubsRef: { current: new Map([['pty-1', noop]]) },
    terminalFrameRef: { current: { width: 396, height: 680 } },
    getTerminalRef: () => ({
      awaitReady: async () => {},
      fitDimensions: () => ({ cols: 48, rows: 34 })
    }),
    unsubscribeTerminal: noop,
    subscribeToTerminal: noop,
    scheduleDelayedAction: (fn) => fn(),
    showToast: noop,
    ...overrides
  }
}

describe('terminal initial viewport fit state-machine invariants', () => {
  it('seeds initial frame height without refitting, ignores 0 collapse, and refits on real changes', () => {
    const initial = reduceTerminalFrameHeightRefit(
      { frameHeight: 0, keyboardVisible: false, pending: false },
      { type: 'frame-height', height: 680 }
    )
    expect(initial).toEqual({
      state: { frameHeight: 680, keyboardVisible: false, pending: false },
      shouldRefit: false
    })
    const collapsed = reduceTerminalFrameHeightRefit(initial.state, {
      type: 'frame-height',
      height: 0
    })
    expect(collapsed).toEqual({ state: initial.state, shouldRefit: false })
    expect(
      reduceTerminalFrameHeightRefit(collapsed.state, { type: 'frame-height', height: 520 })
    ).toEqual({
      state: { frameHeight: 520, keyboardVisible: false, pending: false },
      shouldRefit: true
    })
  })

  it('converges in-place even when Resized precedes reply, falls back on applied:false/unsupported, and drops stale delayed retries', async () => {
    const runFit = async (
      updateReply:
        | { ok: true; result: { updated: boolean; applied: boolean } }
        | { ok: false; error: { code: string; message: string } }
    ) => {
      const budget = new TerminalViewportResubscribeBudget()
      const terminalUnsubs = new Map<string, () => void>([['pty-1', noop]])
      let [resubscribes, reflowed, updatedSubscription] = [0, false, false]
      runTerminalViewportFitPass(
        makeFitArgs({
          budget,
          terminalUnsubsRef: { current: terminalUnsubs },
          client: {
            sendRequest: async () => {
              if (updateReply.ok && updateReply.result.applied) {
                budget.observeResize('pty-1', { cols: 48, rows: 34 }, { cols: 48, rows: 34 })
              }
              return { id: '1', ...updateReply }
            },
            updateTerminalSubscriptionViewport: () => {
              updatedSubscription = true
            }
          },
          getTerminalRef: () => ({
            awaitReady: async () => {},
            fitDimensions: () => ({ cols: 48, rows: 34 }),
            reflow: () => {
              reflowed = true
            }
          }),
          unsubscribeTerminal: () => terminalUnsubs.delete('pty-1'),
          subscribeToTerminal: () => {
            resubscribes += 1
            terminalUnsubs.set('pty-1', noop)
          }
        })
      )
      await flushMicrotasks()
      return { resubscribes, reflowed, updatedSubscription, attempts: budget.attempts('pty-1') }
    }

    expect(await runFit({ ok: true, result: { updated: true, applied: true } })).toEqual({
      resubscribes: 0,
      reflowed: true,
      updatedSubscription: true,
      attempts: 0
    })
    expect(await runFit({ ok: true, result: { updated: true, applied: false } })).toEqual({
      resubscribes: 1,
      reflowed: false,
      updatedSubscription: false,
      attempts: 1
    })
    expect(
      await runFit({ ok: false, error: { code: 'method_not_found', message: 'unknown' } })
    ).toEqual({
      resubscribes: 1,
      reflowed: false,
      updatedSubscription: false,
      attempts: 1
    })

    const budget = new TerminalViewportResubscribeBudget()
    budget.chargeAttempt('pty-1')
    const viewportRef = { current: { cols: 48, rows: 34 } }
    const delayed: (() => void)[] = []
    let sentRequests = 0
    runTerminalViewportFitPass(
      makeFitArgs({
        budget,
        sentViewport: { cols: 48, rows: 34 },
        viewportRef,
        viewportMeasuredRef: { current: true },
        client: {
          sendRequest: async () => {
            sentRequests += 1
            return { id: '1', ok: true, result: { updated: true, applied: true } }
          },
          updateTerminalSubscriptionViewport: noop
        },
        scheduleDelayedAction: (fn) => delayed.push(fn)
      })
    )
    await flushMicrotasks()
    viewportRef.current = { cols: 60, rows: 40 }
    for (const fn of delayed) {
      fn()
    }
    await flushMicrotasks()
    expect(sentRequests).toBe(0)
  })
})
