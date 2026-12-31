import { expect, it } from 'vitest'
import { RendererTerminalSerializerReadiness } from '../../../ipc/pty/pane/renderer-terminal-serializer-readiness'
import { OrcaRuntimeService } from '../../orca-runtime'

const RETAINED = 128

it('keeps an ended terminal readable while the runtime lists it, and nothing after that', async () => {
  const readiness = new RendererTerminalSerializerReadiness()
  const runtime = new OrcaRuntimeService(null)
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    forgetRendererSerializer: (ptyId) => readiness.clear(ptyId)
  })
  const start = (ptyId: string, connectionId: string | null = null): void => {
    runtime.parts.registry.registerPty(ptyId, 'repo::/w', connectionId)
    readiness.beginIncarnation(ptyId)
    readiness.markReady(ptyId)
  }

  start('running')
  const lost = 'ssh:host@@relay'
  start(lost, 'host')
  await runtime.parts.exits.onPtyExit(lost, -1)
  expect(readiness.has(lost)).toBe(true)
  const ended = Array.from({ length: RETAINED + 40 }, (_, index) => `ended-${index}`)
  for (const ptyId of ended) {
    start(ptyId)
    await runtime.parts.exits.onPtyExit(ptyId, 0, undefined, { providerExitObserved: true })
  }

  const kept = ended.filter((ptyId) => readiness.has(ptyId) || readiness.generation(ptyId) > 0)
  expect(kept).toEqual(ended.filter((ptyId) => runtime.parts.records.ptysById.has(ptyId)))
  expect(kept).toHaveLength(RETAINED)
  expect(readiness.has('running')).toBe(true)
  expect(readiness.has(lost)).toBe(false)

  const [reused] = ended
  runtime.parts.registry.registerPty(reused, 'repo::/w', null)
  readiness.beginIncarnation(reused, true)
  expect(readiness.has(reused)).toBe(false)
  readiness.markReady(reused)
  start('last')
  await runtime.parts.exits.onPtyExit('last', 0, undefined, { providerExitObserved: true })
  start('one more')
  await runtime.parts.exits.onPtyExit('one more', 0, undefined, { providerExitObserved: true })
  expect(readiness.has(reused)).toBe(true)
})

it('wakes a waiter although its terminal was forgotten and started again meanwhile', async () => {
  const readiness = new RendererTerminalSerializerReadiness()
  readiness.markReady('pty')
  readiness.markReady('pty')
  const woken = readiness.wait('pty', readiness.generation('pty'), 1000)
  readiness.clear('pty')
  readiness.markReady('pty')
  expect(await woken).toBe(true)
})
