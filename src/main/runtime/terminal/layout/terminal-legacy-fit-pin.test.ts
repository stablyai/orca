import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

async function pinnedRuntime() {
  const runtime = new OrcaRuntimeService()
  let size = { cols: 120, rows: 40 }
  const refused = new Set<number>()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => size,
    resize: (_, cols, rows) => {
      if (refused.has(cols)) {
        return false
      }
      size = { cols, rows }
      return true
    }
  })
  runtime.registerPty('pty-1', 'wt-1')
  await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
  runtime.setMobileDisplayMode('pty-1', 'desktop')
  await runtime.applyMobileDisplayMode('pty-1')
  return { runtime, refused, size: () => size }
}

it.each(['mobile', 'desktop'])(
  'honors a legacy phone fit over a Desktop pin with a %s floor',
  async (floor) => {
    const { runtime, refused, size } = await pinnedRuntime()
    try {
      if (floor === 'desktop') {
        await runtime.reclaimTerminalForDesktop('pty-1')
      }
      const reply = await runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26)
      expect([
        reply.mode,
        reply.cols,
        reply.rows,
        runtime.getMobileDisplayMode('pty-1'),
        size()
      ]).toEqual(['mobile-fit', 60, 26, 'auto', { cols: 60, rows: 26 }])
      refused.add(120)
      await expect(runtime.resizeForClient('pty-1', 'restore', 'phone')).rejects.toThrow(
        'resize_failed'
      )
      expect([
        runtime.getMobileDisplayMode('pty-1'),
        runtime.getTerminalFitOverride('pty-1')?.cols,
        size()
      ]).toEqual(['auto', 60, { cols: 60, rows: 26 }])
      refused.delete(120)
      await runtime.resizeForClient('pty-1', 'restore', 'phone')
      expect(size()).toEqual({ cols: 120, rows: 40 })
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)

it.each([
  ['none', true, 'desktop', 120, 40],
  ['desktop', false, 'desktop', 120, 40],
  ['desktop', true, 'desktop', 120, 40],
  ['auto', false, 'auto', 48, 24],
  ['auto', true, 'auto', 48, 24],
  ['restore', false, 'desktop', 120, 40],
  ['restore', true, 'desktop', 120, 40],
  ['aba', false, 'desktop', 120, 40]
] as const)(
  'preserves the latest choice %s across a legacy fit (refused=%s)',
  async (choice, reject, mode, cols, rows) => {
    const { runtime, refused, size } = await pinnedRuntime()
    try {
      if (reject) {
        refused.add(60)
      }
      const fit = runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26).then(
        () => true,
        () => false
      )
      const changes: Promise<boolean>[] = []
      if (choice === 'desktop' || choice === 'auto') {
        runtime.setMobileDisplayMode('pty-1', choice)
        changes.push(runtime.applyMobileDisplayMode('pty-1'))
      } else if (choice === 'restore') {
        changes.push(runtime.reclaimTerminalForDesktop('pty-1'))
      } else if (choice === 'aba') {
        refused.add(48)
        runtime.setMobileDisplayMode('pty-1', 'auto')
        changes.push(runtime.applyMobileDisplayMode('pty-1'))
        runtime.setMobileDisplayMode('pty-1', 'desktop')
        changes.push(runtime.applyMobileDisplayMode('pty-1'))
      }
      const [accepted, ...results] = await Promise.all([fit, ...changes])
      expect([accepted, runtime.getMobileDisplayMode('pty-1'), size()]).toEqual([
        !reject,
        mode,
        { cols, rows }
      ])
      if (choice === 'restore') {
        expect([results, runtime.getDriver('pty-1')]).toEqual([[true], { kind: 'desktop' }])
      }
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)

it.each([
  [false, false, 'auto', 70, 28],
  [false, true, 'auto', 60, 26],
  [true, false, 'auto', 70, 28],
  [true, true, 'desktop', 120, 40]
] as const)(
  'keeps the last successful fit when overlapping fits refuse %s/%s',
  async (first, second, mode, cols, rows) => {
    const { runtime, refused, size } = await pinnedRuntime()
    try {
      if (first) {
        refused.add(60)
      }
      if (second) {
        refused.add(70)
      }
      const results = await Promise.all(
        [
          runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26),
          runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 70, 28)
        ].map((p) =>
          p.then(
            () => true,
            () => false
          )
        )
      )
      expect([results, runtime.getMobileDisplayMode('pty-1'), size()]).toEqual([
        [!first, !second],
        mode,
        { cols, rows }
      ])
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)

it.each(['desktop', 'restore', 'auto'])(
  'rejects a queued legacy fit superseded by a newer %s choice',
  async (choice) => {
    const { runtime, size } = await pinnedRuntime()
    try {
      runtime.setMobileDisplayMode('pty-1', 'auto')
      await runtime.applyMobileDisplayMode('pty-1')
      runtime.setMobileDisplayMode('pty-1', 'desktop')
      const leading = runtime.applyMobileDisplayMode('pty-1')
      let normal: Promise<boolean> | undefined
      if (choice === 'auto') {
        runtime.setMobileDisplayMode('pty-1', 'auto')
        normal = runtime.applyMobileDisplayMode('pty-1')
      }
      const fit = runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26).then(
        () => true,
        () => false
      )
      runtime.setMobileDisplayMode('pty-1', choice === 'auto' ? 'auto' : 'desktop')
      const newer =
        choice === 'restore'
          ? runtime.reclaimTerminalForDesktop('pty-1')
          : runtime.applyMobileDisplayMode('pty-1')
      const [, accepted] = await Promise.all([leading, fit, newer, normal])
      expect([accepted, runtime.getMobileDisplayMode('pty-1'), size()]).toEqual([
        false,
        choice === 'auto' ? 'auto' : 'desktop',
        choice === 'auto' ? { cols: 48, rows: 24 } : { cols: 120, rows: 40 }
      ])
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)

it.each([false, true])(
  'settles coalesced legacy fits at the applied grid (refused=%s)',
  async (reject) => {
    const { runtime, refused, size } = await pinnedRuntime()
    try {
      runtime.setMobileDisplayMode('pty-1', 'auto')
      await runtime.applyMobileDisplayMode('pty-1')
      runtime.setMobileDisplayMode('pty-1', 'desktop')
      const leading = runtime.applyMobileDisplayMode('pty-1')
      if (reject) {
        refused.add(70)
      }
      const fits = [
        runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26),
        runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 70, 28)
      ].map((p) =>
        p.then(
          (reply) => [reply.cols, reply.rows],
          () => null
        )
      )
      const [, first, second] = await Promise.all([leading, ...fits])
      expect([first, second, runtime.getMobileDisplayMode('pty-1'), size()]).toEqual(
        reject
          ? [null, null, 'desktop', { cols: 120, rows: 40 }]
          : [[70, 28], [70, 28], 'auto', { cols: 70, rows: 28 }]
      )
      if (!reject) {
        runtime.setMobileDisplayMode('pty-1', 'desktop')
        await runtime.applyMobileDisplayMode('pty-1')
        runtime.setMobileDisplayMode('pty-1', 'auto')
        await runtime.applyMobileDisplayMode('pty-1')
        expect(size()).toEqual({ cols: 70, rows: 28 })
      }
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)

it.each(['pin', 'hold'])(
  'keeps a later fit eligible after implicit Auto from a %s',
  async (choice) => {
    const { runtime, refused, size } = await pinnedRuntime()
    try {
      if (choice === 'hold') {
        runtime.setMobileDisplayMode('pty-1', 'auto')
        await runtime.applyMobileDisplayMode('pty-1')
        await runtime.reclaimTerminalForDesktop('pty-1')
      }
      const first = runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26)
      refused.add(120)
      const middle = runtime.resizeForClient('pty-1', 'restore', 'phone')
      const last = runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 70, 28)
      const results = await Promise.all(
        [first, middle, last].map((p) =>
          p.then(
            () => true,
            () => false
          )
        )
      )
      expect([results, runtime.getMobileDisplayMode('pty-1'), size()]).toEqual([
        [true, false, true],
        'auto',
        { cols: 70, rows: 28 }
      ])
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)
