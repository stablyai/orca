import { expect, it, vi } from 'vitest'
import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import type { PluginEnvelope } from '../../../../shared/plugins/frames/plugin-protocol'
import { createPluginWorkerTerminalStreams } from '../parent-process/plugin-worker-terminal-streams'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'
import type { PluginTerminalOutputSource } from './plugin-terminal-streams'

type WatchListener = Parameters<PluginTerminalOutputSource['watch']>[1]

function streamFixture(grantedCapabilities: PluginCapabilityKind[], ptyId: string | null) {
  const sent: PluginEnvelope[] = []
  const stopWatching = vi.fn()
  const output: { listener?: WatchListener } = {}
  const source = {
    ptyFor: vi.fn(() => ptyId),
    screen: async () => ({ ansi: '\x1b[1mhi', cols: 80, rows: 24 }),
    size: () => ({ cols: 80, rows: 24 }),
    watch: vi.fn((_ptyId: string, listener: WatchListener) => {
      output.listener = listener
      return stopWatching
    })
  } satisfies PluginTerminalOutputSource
  let nextId = 0
  const worker = createPluginWorkerTerminalStreams({
    nextId: () => nextId++,
    send: (message) => sent.push(message)
  })
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      terminalOutput: source
    }
  })
  const subscribe = () =>
    executePluginHostCall({
      pluginId: 'test.watcher',
      method: 'terminal.subscribe',
      params: { terminalId: 'term_1' },
      surface: 'worker',
      grantedCapabilities,
      services,
      scope: { assertActive: () => {}, terminalStreams: worker.channel }
    })
  const messages = () => sent.flatMap((message) => (message.kind === 'req' ? [message] : []))
  return { sent, messages, output, source, stopWatching, worker, subscribe }
}

it('refuses a plugin without terminal:read before it reaches the terminal', async () => {
  const fixture = streamFixture(['workspace:read'], 'pty-1')
  await expect(fixture.subscribe()).resolves.toMatchObject({ ok: false, code: 'capability_denied' })
  expect(fixture.source.ptyFor).not.toHaveBeenCalled()
  expect(fixture.source.watch).not.toHaveBeenCalled()
  expect(fixture.sent).toEqual([])
})

it('refuses an id terminal.read could not read', async () => {
  const fixture = streamFixture(['terminal:read'], null)
  await expect(fixture.subscribe()).resolves.toEqual({
    ok: false,
    code: 'action_failed',
    error: 'no live terminal has this id'
  })
  expect(fixture.source.watch).not.toHaveBeenCalled()
  expect(fixture.worker.openCount()).toBe(0)
})

it('sends the snapshot before answering, and lets go of the terminal when the worker goes', async () => {
  const fixture = streamFixture(['terminal:read'], 'pty-1')
  await expect(fixture.subscribe()).resolves.toEqual({ ok: true, value: { ok: true } })
  expect(fixture.sent.map((message) => message.kind === 'req' && message.params)).toEqual([
    { type: 'snapshot', terminalId: 'term_1', ansi: '\x1b[1mhi', cols: 80, rows: 24 }
  ])
  expect(fixture.worker.openCount()).toBe(1)

  fixture.worker.closeAll()
  expect(fixture.stopWatching).toHaveBeenCalledOnce()
  expect(fixture.worker.openCount()).toBe(0)
})

it('stops sending output a slow worker has not taken, then starts it over from the final screen', async () => {
  const fixture = streamFixture(['terminal:read'], 'pty-1')
  await fixture.subscribe()
  // Each 64 KiB chunk flushes at once; 4 MiB is far past what may wait unacked.
  for (let chunk = 0; chunk < 64; chunk++) {
    fixture.output.listener?.data('x'.repeat(64 * 1024))
  }
  const unacked = fixture.messages()
  const sentChars = unacked.reduce((chars, { params }) => chars + JSON.stringify(params).length, 0)
  expect(sentChars).toBeLessThanOrEqual(1024 * 1024 + 64 * 1024)
  fixture.output.listener?.exit()
  expect(fixture.messages()).toHaveLength(unacked.length)

  for (const { id } of unacked) {
    fixture.worker.settle(id)
  }
  await vi.waitFor(() => expect(fixture.messages()).toHaveLength(unacked.length + 2))
  expect(
    fixture
      .messages()
      .map(({ params }) => params)
      .slice(-2)
  ).toEqual([
    { type: 'snapshot', terminalId: 'term_1', ansi: '\x1b[1mhi', cols: 80, rows: 24 },
    { type: 'exit', terminalId: 'term_1' }
  ])
  expect(fixture.worker.openCount()).toBe(0)
})
