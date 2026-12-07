import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

const DESKTOP = { cols: 120, rows: 40 }
const PHONE = { cols: 48, rows: 24 }

function createRuntime(ptyId: string, options?: { autoRestoreFitMs?: number | null }) {
  const store =
    options?.autoRestoreFitMs !== undefined
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only reads mobileAutoRestoreFitMs via store.getSettings().
        ({
          getSettings: () => ({ mobileAutoRestoreFitMs: options.autoRestoreFitMs })
        } as unknown as ConstructorParameters<typeof OrcaRuntimeService>[0])
      : undefined
  const runtime = new OrcaRuntimeService(store)
  const resizes: { ptyId: string; cols: number; rows: number }[] = []
  const sizes = new Map<string, { cols: number; rows: number }>([[ptyId, DESKTOP]])
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    resize: (id, cols, rows) => {
      resizes.push({ ptyId: id, cols, rows })
      sizes.set(id, { cols, rows })
      return true
    },
    getSize: (id) => sizes.get(id) ?? DESKTOP,
    getForegroundProcess: async () => 'bash'
  })
  runtime.registerPty(ptyId, 'wt-1')
  runtime.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
  return { runtime, resizes, sizes }
}

describe('desktop Restore hold vs explicit mobile reopen', () => {
  it('keeps passive resubscribes in desktop mode after Restore, then clears the hold on explicit user open', async () => {
    const { runtime, resizes, sizes } = createRuntime('pty-1')
    try {
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', PHONE)
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('auto')
      expect(sizes.get('pty-1')).toEqual(PHONE)

      await runtime.reclaimTerminalForDesktop('pty-1')
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(sizes.get('pty-1')).toEqual(DESKTOP)

      const resizesBeforePassive = resizes.length
      runtime.handleMobileUnsubscribe('pty-1', 'phone-1')
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', PHONE)
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(resizes.length).toBe(resizesBeforePassive)
      expect(sizes.get('pty-1')).toEqual(DESKTOP)

      runtime.handleMobileUnsubscribe('pty-1', 'phone-1')
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', PHONE, { intent: 'user' })
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('auto')
      expect(sizes.get('pty-1')).toEqual(PHONE)

      // An explicit mobile desktop pin survives Restore and explicit user reopens.
      runtime.setMobileDisplayMode('pty-1', 'desktop')
      await runtime.applyMobileDisplayMode('pty-1')
      await runtime.reclaimTerminalForDesktop('pty-1')
      runtime.handleMobileUnsubscribe('pty-1', 'phone-1')
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', PHONE, { intent: 'user' })
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(sizes.get('pty-1')).toEqual(DESKTOP)
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  })

  it('captures fresh desktop width and restores on later unsubscribe after explicit reopen inside 250ms soft-leave grace', async () => {
    vi.useFakeTimers()
    const { runtime, sizes } = createRuntime('pty-soft', { autoRestoreFitMs: 5_000 })
    try {
      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', PHONE)
      await runtime.reclaimTerminalForDesktop('pty-soft')
      expect(sizes.get('pty-soft')).toEqual(DESKTOP)

      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      // Desktop resizes while phone is in soft-leave grace; explicit reopen must capture the new width.
      sizes.set('pty-soft', { cols: 140, rows: 45 })
      runtime.recordRendererGeometry('pty-soft', 140, 45)

      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', undefined, { intent: 'user' })
      expect(runtime.getMobileDisplayMode('pty-soft')).toBe('auto')

      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', PHONE)
      expect(sizes.get('pty-soft')).toEqual(PHONE)

      // A no-viewport handoff inside soft-leave grace (e.g. Native Chat lease) must keep wasResizedToPhone so auto-restore runs.
      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', undefined)

      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(sizes.get('pty-soft')).toEqual({ cols: 140, rows: 45 })
    } finally {
      await runtime.onPtyExit('pty-soft', 0)
      vi.useRealTimers()
    }
  })

  it('does not clobber mobile driver or phone fit when explicit reopen overlaps an in-flight Restore', async () => {
    const { runtime, sizes } = createRuntime('pty-race')
    try {
      await runtime.handleMobileSubscribe('pty-race', 'phone-1', PHONE)
      const [reclaimed] = await Promise.all([
        runtime.reclaimTerminalForDesktop('pty-race'),
        runtime.handleMobileSubscribe('pty-race', 'phone-1', PHONE, { intent: 'user' })
      ])

      expect(reclaimed).toBe(false)
      expect(runtime.getMobileDisplayMode('pty-race')).toBe('auto')
      expect(runtime.getDriver('pty-race')).toEqual({ kind: 'mobile', clientId: 'phone-1' })
      expect(sizes.get('pty-race')).toEqual(PHONE)
      expect(runtime.getAllTerminalFitOverrides().has('pty-race')).toBe(true)
    } finally {
      await runtime.onPtyExit('pty-race', 0)
    }
  })
})
