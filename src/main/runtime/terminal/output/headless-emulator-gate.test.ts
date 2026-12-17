import { beforeAll, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { loadHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { HeadlessEmulatorGate } from './headless-emulator-gate'

type RuntimeInternals = {
  headlessEmulatorGate: HeadlessEmulatorGate
  headlessTerminals: Map<string, RuntimeHeadlessTerminal>
}

const grid = { cols: 80, rows: 24 }
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

beforeAll(async () => {
  await loadHeadlessEmulator()
})

/** The runtime sees its emulator chunk only once `release` runs, as when a byte beats the spawn preload. */
function createRuntimeBeforeLoad(
  controller: Partial<Parameters<OrcaRuntimeService['setPtyController']>[0] & object> = {}
) {
  const runtime = new OrcaRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid,
    ...controller
  })
  let loaded = false
  let resolveLoad!: () => void
  const load = new Promise<void>((resolve) => {
    resolveLoad = resolve
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reaches the runtime's protected terminal-model fields.
  const internals = runtime as unknown as RuntimeInternals
  internals.headlessEmulatorGate = new HeadlessEmulatorGate(
    () => load,
    () => loaded
  )
  const release = async (): Promise<RuntimeInternals['headlessTerminals']> => {
    loaded = true
    resolveLoad()
    await settle()
    await Promise.all([...internals.headlessTerminals.values()].map((state) => state.writeChain))
    return internals.headlessTerminals
  }
  return { runtime, internals, release }
}

function screen(state: RuntimeHeadlessTerminal | undefined): string[] {
  return (state?.emulator.getVisibleLines() ?? []).map((line) => line.trimEnd()).filter(Boolean)
}

it('mirrors bytes that arrive before the emulator loads in arrival order', async () => {
  const { runtime, internals, release } = createRuntimeBeforeLoad()
  runtime.onPtyData('pty-early', 'one\r\n', 1)
  runtime.onPtyData('pty-early', 'two\r\nthr', 2)
  runtime.onPtyData('pty-early', 'ee', 3)
  expect(internals.headlessTerminals.has('pty-early')).toBe(false)

  const state = (await release()).get('pty-early')
  expect(screen(state)).toEqual(['one', 'two', 'three'])
  expect(state?.outputSequence).toBe(runtime.getPtyOutputSequence('pty-early'))
})

it('keeps a renderer hydration queued ahead of live bytes without writing covered bytes twice', async () => {
  const { runtime, internals, release } = createRuntimeBeforeLoad({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ data: 'abc', ...grid, seq: 3 })
  })
  runtime.onPtyData('pty-hydrate', 'abc', 1)
  runtime.onPtyData('pty-hydrate', 'def', 2)
  expect(internals.headlessTerminals.has('pty-hydrate')).toBe(false)

  expect(screen((await release()).get('pty-hydrate'))).toEqual(['abcdef'])
})

it('keeps a queued seed ahead of later live bytes', async () => {
  const { runtime, internals, release } = createRuntimeBeforeLoad()
  runtime.seedHeadlessTerminal('pty-seed', 'restored\r\n', grid)
  runtime.onPtyData('pty-seed', 'live', 1)
  expect(internals.headlessTerminals.has('pty-seed')).toBe(false)

  expect(screen((await release()).get('pty-seed'))).toEqual(['restored', 'live'])
})

it('leaves no terminal model for a PTY that exits before the emulator loads', async () => {
  const { runtime, release } = createRuntimeBeforeLoad()
  runtime.onPtyData('pty-exit', 'bye', 1)
  const exited = runtime.onPtyExit('pty-exit', 0)

  expect((await release()).has('pty-exit')).toBe(false)
  await exited
})

it('retries a failed load and replays everything queued in call order', async () => {
  let attempts = 0
  let loaded = false
  const gate = new HeadlessEmulatorGate(
    async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('chunk load failed')
      }
      loaded = true
    },
    () => loaded
  )
  const ran: string[] = []
  gate.defer(() => ran.push('first'))
  await settle()
  expect(ran).toEqual([])
  // Later operations still queue behind the failed one rather than overtaking it.
  expect(gate.shouldDefer(false)).toBe(true)

  const second = gate.deferResult(() => {
    ran.push('second')
    return 'done'
  })
  await expect(second).resolves.toBe('done')
  expect(ran).toEqual(['first', 'second'])
  expect(attempts).toBe(2)
  expect(gate.shouldDefer(true)).toBe(false)
})
