import { describe, expect, it } from 'vitest'
import { reduceTerminalFrameHeightRefit } from '../../viewport/terminal-viewport-refit-state'
import {
  runTerminalViewportFitPass,
  TerminalViewportResubscribeBudget,
  type TerminalViewportFitPassArgs
} from './mobile-terminal-viewport-resubscribe'

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const noop = () => {}
const fitDims = { cols: 48, rows: 34 }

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
    getTerminalRef: () => ({ awaitReady: async () => {}, fitDimensions: () => fitDims }),
    unsubscribeTerminal: noop,
    subscribeToTerminal: noop,
    scheduleDelayedAction: (fn) => fn(),
    showToast: noop,
    ...overrides
  }
}

describe('terminal initial viewport fit state-machine invariants', () => {
  it('seeds initial frame height without refitting, ignores 0 collapse, and refits on real changes', () => {
    const start = { frameHeight: 0, keyboardVisible: false, pending: false }
    const step = (state: typeof start, height: number) =>
      reduceTerminalFrameHeightRefit(state, { type: 'frame-height', height })
    const initial = step(start, 680)
    expect(initial).toEqual({ state: { ...start, frameHeight: 680 }, shouldRefit: false })
    const collapsed = step(initial.state, 0)
    expect(collapsed).toEqual({ state: initial.state, shouldRefit: false })
    expect(step(collapsed.state, 520)).toEqual({
      state: { ...start, frameHeight: 520 },
      shouldRefit: true
    })
  })

  it('converges in-place on matching Resized, skips stale reflow on conflicting Resized, falls back on applied:false/unsupported, and drops stale delayed retries', async () => {
    const otherDims = { cols: 48, rows: 28 }
    const runFit = async (
      updateReply:
        | { ok: true; result: { updated: boolean; applied: boolean } }
        | { ok: false; error: { code: string; message: string } },
      inFlightResizes: readonly { cols: number; rows: number }[] = []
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
              inFlightResizes.forEach((r) => budget.observeResize('pty-1', r, fitDims))
              return { id: '1', ...updateReply }
            },
            updateTerminalSubscriptionViewport: () => {
              updatedSubscription = true
            }
          },
          getTerminalRef: () => ({
            awaitReady: async () => {},
            fitDimensions: () => fitDims,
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
      return [resubscribes, reflowed, updatedSubscription, budget.attempts('pty-1')] as const
    }

    const applied = { ok: true as const, result: { updated: true, applied: true } }
    const unapplied = { ok: true as const, result: { updated: true, applied: false } }
    const unsupported = { ok: false as const, error: { code: 'method_not_found', message: 'x' } }
    expect(await runFit(applied, [fitDims])).toEqual([0, true, true, 0])
    expect(await runFit(applied, [otherDims])).toEqual([1, false, false, 1])
    expect(await runFit(applied, [fitDims, otherDims])).toEqual([0, false, false, 0])
    expect(await runFit(unapplied)).toEqual([1, false, false, 1])
    expect(await runFit(unsupported)).toEqual([1, false, false, 1])

    const budget = new TerminalViewportResubscribeBudget()
    budget.chargeAttempt('pty-1')
    const viewportRef = { current: fitDims }
    const delayed: (() => void)[] = []
    let sentRequests = 0
    runTerminalViewportFitPass(
      makeFitArgs({
        budget,
        sentViewport: fitDims,
        viewportRef,
        viewportMeasuredRef: { current: true },
        client: {
          sendRequest: async () => ({ id: String(++sentRequests), ...applied }),
          updateTerminalSubscriptionViewport: noop
        },
        scheduleDelayedAction: (fn) => delayed.push(fn)
      })
    )
    await flushMicrotasks()
    viewportRef.current = { cols: 60, rows: 40 }
    delayed.forEach((fn) => fn())
    await flushMicrotasks()
    expect(sentRequests).toBe(0)
  })
})
