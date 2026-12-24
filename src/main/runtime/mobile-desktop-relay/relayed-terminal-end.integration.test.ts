// Every terminal of a relayed host shares one multiplex: one that ends must not freeze the others.
import '../rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../shared/terminal/stream/terminal-stream-protocol'
import { OrcaRuntimeService } from '../orca-runtime'
import { pair, TARGET } from './mobile-desktop-relay-phone.test-fixture'
import { startRelayTopology } from './relayed-lanes-topology.test-fixture'

vi.mock('../rpc/server/pairing/wsl-orcad-runtime-children', () => ({
  hostsRuntimeChildren: () => true
}))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

const ENDING = 11
const STAYING = 12

it('keeps a relayed host’s other terminals live, both ways, when one terminal exits', async () => {
  const written: [string, string][] = []
  const runtime = new OrcaRuntimeService()
  runtime.setPtyController({
    write: (ptyId, data) => written.push([ptyId, data]) > 0,
    kill: () => true,
    getForegroundProcess: async () => 'bash'
  })
  const handleOf = (ptyId: string): string => {
    runtime.registerPty(ptyId, 'wt-1')
    return runtime['issuePtyHandle'](runtime['ptysById'].get(ptyId)!)
  }
  const { desktop } = await startRelayTopology(cleanups, { hostRuntime: runtime })
  const laptop = new RemoteRuntimeSharedControlConnection(
    pairedRuntimeConnectionFromOffer(pair(desktop, 'runtime', 'Laptop')),
    { binaryChannels: true }
  )
  cleanups.push(() => laptop.close())

  const events: unknown[] = []
  const errorFrames: [number, string][] = []
  let output = ''
  let closed = false
  const ready = Promise.withResolvers<void>()
  const stream = await laptop.subscribe(
    'terminal.multiplex',
    {},
    10_000,
    {
      onResponse: (response) => {
        events.push(response.ok ? response.result : response.error)
        ready.resolve()
      },
      onBinary: (bytes) => {
        const frame = decodeTerminalStreamFrame(bytes)
        if (frame?.streamId === STAYING && frame.opcode === TerminalStreamOpcode.Output) {
          output += decodeTerminalStreamText(frame.payload)
        } else if (frame?.opcode === TerminalStreamOpcode.Error) {
          errorFrames.push([frame.streamId, decodeTerminalStreamText(frame.payload)])
        }
      },
      onError: () => {},
      onClose: () => (closed = true)
    },
    undefined,
    {
      binaryChannel: true,
      executionHost: TARGET,
      channelCapabilities: remoteRuntimeClientCapabilities()
    }
  )
  await ready.promise
  const send = (opcode: TerminalStreamOpcode, streamId: number, payload: Uint8Array): boolean =>
    stream.sendBinary(encodeTerminalStreamFrame({ opcode, streamId, seq: 0, payload }))
  const attach = (ptyId: string, streamId: number): boolean =>
    send(
      TerminalStreamOpcode.Subscribe,
      0,
      encodeTerminalStreamJson({
        terminal: handleOf(ptyId),
        streamId,
        client: { id: 'laptop', type: 'desktop' }
      })
    )
  attach('pty-ending', ENDING)
  attach('pty-staying', STAYING)
  await vi.waitFor(() => {
    expect(events).toContainEqual(expect.objectContaining({ type: 'subscribed', streamId: ENDING }))
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'subscribed', streamId: STAYING })
    )
  })

  await runtime.onPtyExit('pty-ending', 0)
  await vi.waitFor(() => {
    expect(events).toContainEqual({
      type: 'terminal-ended',
      ended: { streamId: ENDING, verdict: 'exited' }
    })
    // Older windows retry most other wordings at once, without end.
    expect(errorFrames).toEqual([[ENDING, expect.stringContaining('terminal_handle_stale')]])
  })

  runtime.onPtyData('pty-staying', 'still here', 1)
  send(TerminalStreamOpcode.Input, STAYING, encodeTerminalStreamText('ls\r'))
  await vi.waitFor(() => {
    expect(output).toBe('still here')
    expect(written).toEqual([['pty-staying', 'ls\r']])
  })
  expect(closed).toBe(false)
})
