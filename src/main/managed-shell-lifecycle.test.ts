import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManagedShellLifecycle } from './managed-shell-lifecycle'

let root: string
let statePath: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-lifecycle-parser-'))
  statePath = join(root, 'state')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const event = (sequence: number, phase: string, binding = 'test-launch') => {
  writeFileSync(statePath, `${binding};${sequence};${phase}\n`, { mode: 0o600 })
  return `\x1b]777;orca-shell-lifecycle;${binding};${sequence};${phase}\x07`
}

describe.skipIf(process.platform === 'win32')('managed shell lifecycle', () => {
  it('distinguishes a prompt from a childless builtin and a restored prompt', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    lifecycle.accept(event(1, 'prompt'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'prompt' })
    lifecycle.accept(event(2, 'running'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'running' })
    lifecycle.accept(event(3, 'prompt'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'prompt' })
  })

  it('filters a revoked split prompt but still accepts the next sequence', async () => {
    const frame = event(1, 'prompt')
    for (let split = 1; split < frame.length; split++) {
      const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
      expect(lifecycle.accept(event(1, 'prompt').slice(0, split))).toBe('')
      lifecycle.invalidateInput()
      expect(lifecycle.accept(`${frame.slice(split)}visible`)).toBe('visible')
      expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
      lifecycle.accept(event(2, 'running'))
      expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'running' })
    }
  })

  it('strips private events across every split without hiding ordinary output', async () => {
    const input = `before${event(1, 'prompt')}after`
    for (let split = 0; split <= input.length; split++) {
      const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
      expect(lifecycle.accept(input.slice(0, split)) + lifecycle.accept(input.slice(split))).toBe(
        'beforeafter'
      )
      expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'prompt' })
    }
  })

  it.each(['\x07', '\x1b\\'])(
    'filters every private suffix and chunk split after a gap (%j)',
    (ending) => {
      for (const phase of ['prompt', 'running', 'unknown']) {
        const packet = `\x1b]777;orca-shell-lifecycle;test-launch;21;${phase}${ending}`
        for (let cut = 1; cut < packet.length; cut++) {
          const retained = `${packet.slice(cut)}PUBLIC_AFTER_GAP`
          for (let split = 0; split <= retained.length; split++) {
            const lifecycle = new ManagedShellLifecycle('test-launch')
            lifecycle.accept('\x1b]777;orca-shell-lifecycle;test-')
            lifecycle.invalidateOutputGap()
            expect(
              lifecycle.accept(retained.slice(0, split)) + lifecycle.accept(retained.slice(split))
            ).toBe('PUBLIC_AFTER_GAP')
          }
        }
      }
    }
  )

  it('keeps pending gap recovery across another handover and passes nonprivate output', () => {
    const lifecycle = new ManagedShellLifecycle('test-launch')
    lifecycle.invalidateOutputGap()
    expect(lifecycle.accept('launch;2;pro')).toBe('')
    const imported = new ManagedShellLifecycle(
      'test-launch',
      undefined,
      lifecycle.exportHandoverState()
    )
    expect(imported.accept('mpt\x07VISIBLE')).toBe('VISIBLE')
    for (const output of [
      'public output without a terminator',
      'prompt-like ordinary output',
      '1'.repeat(600)
    ]) {
      imported.invalidateOutputGap()
      expect(imported.accept(output)).toBe(output)
    }
  })

  it('does not suppress oversized ordinary output that resembles a completed suffix', () => {
    const lifecycle = new ManagedShellLifecycle('test-launch')
    lifecycle.invalidateOutputGap()
    const output = `${'1'.repeat(600)};prompt\x07VISIBLE`
    expect(lifecycle.accept(output)).toBe(output)
  })

  it('reestablishes fresh producer evidence after gap resynchronization', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    lifecycle.accept(event(1, 'prompt'))
    lifecycle.invalidateOutputGap()
    lifecycle.accept(event(2, 'running'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'running' })
    lifecycle.accept(event(3, 'prompt'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'prompt' })
  })

  it('never promotes raw OSC133, foreign launches, or reordered events to prompt', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    lifecycle.accept('\x1b]133;A\x07\x1b]133;B\x07')
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
    lifecycle.accept(event(1, 'prompt', 'other-launch'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
    lifecycle.accept(event(2, 'prompt'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
    lifecycle.accept(event(1, 'prompt'))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
  })

  it('revokes prompt on input, children, unavailable inspection and a raced observation', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    lifecycle.accept(event(1, 'prompt'))
    expect(await lifecycle.observe('children')).toMatchObject({
      phase: 'unknown',
      reason: 'children'
    })
    expect(await lifecycle.observe('unverifiable')).toMatchObject({ phase: 'unknown' })
    const before = lifecycle.generation
    lifecycle.invalidateInput()
    expect(await lifecycle.observe('no-children')).toMatchObject({
      phase: 'unknown',
      reason: 'input'
    })
    lifecycle.accept(event(2, 'prompt'))
    expect(await lifecycle.observe('no-children', before)).toMatchObject({
      phase: 'unknown',
      reason: 'generation-changed'
    })
  })

  it('expires retained evidence without refreshing its age on read', async () => {
    vi.useFakeTimers()
    try {
      const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
      lifecycle.accept(event(1, 'prompt'))
      vi.advanceTimersByTime(5_000)
      utimesSync(statePath, new Date(), new Date())
      expect(await lifecycle.observe('no-children')).toMatchObject({
        phase: 'prompt',
        signalAgeMs: 5_000
      })
      vi.advanceTimersByTime(5_000)
      utimesSync(statePath, new Date(), new Date())
      expect(await lifecycle.observe('no-children')).toMatchObject({
        phase: 'prompt',
        signalAgeMs: 10_000
      })
      vi.advanceTimersByTime(20_001)
      utimesSync(statePath, new Date(), new Date())
      expect(await lifecycle.observe('no-children')).toMatchObject({
        phase: 'unknown',
        reason: 'stale',
        signalAgeMs: expect.any(Number)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('revokes a retained prompt while a new private event is incomplete', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    lifecycle.accept(event(1, 'prompt'))
    const next = event(2, 'running')
    lifecycle.accept(next.slice(0, -1))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
    lifecycle.accept(next.slice(-1))
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'running' })
  })

  it('bounds and suppresses oversized private events before recovering', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    expect(lifecycle.accept(`\x1b]777;orca-shell-lifecycle;${'x'.repeat(10_000)}`)).toBe('')
    expect(await lifecycle.observe('no-children')).toMatchObject({
      phase: 'unknown',
      reason: 'invalid-event'
    })
    expect(lifecycle.accept('more-private-data\x07public')).toBe('public')
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
  })
  it('requires live corroboration before delayed events can undo input invalidation', async () => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    lifecycle.invalidateInput()
    lifecycle.accept(event(1, 'prompt'))
    writeFileSync(statePath, 'test-launch;2;running\n', { mode: 0o600 })
    expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'unknown' })
    lifecycle.accept(event(2, 'running'))
    lifecycle.accept(event(3, 'prompt'))
    expect(await lifecycle.observe('no-children')).toMatchObject({
      phase: 'prompt',
      confidence: 'cooperative'
    })
  })
})

describe('managed shell lifecycle output filtering', () => {
  it('keeps every output chunk unchanged without a lifecycle binding', async () => {
    const lifecycle = new ManagedShellLifecycle(undefined)
    const chunks = ['before\x1b]777;orca-shell-lifecycle;', `${'x'.repeat(600)}\x1b[31mvisible`]
    for (const chunk of chunks) {
      expect(lifecycle.accept(chunk)).toBe(chunk)
    }
    expect(await lifecycle.observe('no-children')).toMatchObject({
      phase: 'unknown',
      confidence: 'none'
    })
  })

  it.each(['\x1b[31m', '\x18', '\x1a'])(
    'stops suppressing oversized event output at an abort sequence %j',
    async (abort) => {
      const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
      expect(lifecycle.accept(`before\x1b]777;orca-shell-lifecycle;${'x'.repeat(600)}`)).toBe(
        'before'
      )
      expect(lifecycle.accept(`${abort}visible`)).toBe(`${abort}visible`)
      expect(await lifecycle.observe('no-children')).toMatchObject({
        phase: 'unknown',
        confidence: 'none'
      })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'recognizes a fresh event after an interrupted partial frame',
    async () => {
      const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
      expect(lifecycle.accept('\x1b]777;orca-shell-lifecycle;test-launch;')).toBe('')
      expect(lifecycle.accept(event(1, 'prompt'))).toBe('')
      expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'prompt' })
    }
  )

  it.each([
    ['\\visible', 'visible'],
    ['[31mvisible', '\x1b[31mvisible']
  ])('handles a trailing ESC across chunks followed by %j', (next, expected) => {
    const lifecycle = new ManagedShellLifecycle('test-launch', statePath)
    expect(lifecycle.accept(`\x1b]777;orca-shell-lifecycle;${'x'.repeat(600)}\x1b`)).toBe('')
    expect(lifecycle.accept(next)).toBe(expected)
  })
})
