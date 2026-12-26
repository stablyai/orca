import { afterEach, expect, it, vi } from 'vitest'
import { createTerminalStreamFixtures } from '@/components/terminal-pane/pty-transport/remote/remote-runtime-pty-transport-stream-fixtures'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { replaceRuntimeEnvironmentRevisions } from '../../../rpc/environment-revisions/runtime-environment-revision'
import {
  recordRuntimeSubscription,
  stubRuntimeEnvironmentBridge,
  type RecordedRuntimeSubscriptionCallbacks
} from '../../../rpc/testing/runtime-environment-bridge-fixture'
import { subscribeToRuntimeTerminalData } from '../runtime-terminal-data-subscription'
import { getRemoteRuntimeTerminalMultiplexer } from '../registry/remote-runtime-terminal-multiplexer-registry'
import { RemoteRuntimeTerminalMultiplexer } from './remote-runtime-terminal-multiplexer'

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('pins WSL to its parent and refuses a re-registration during setup even at the same revision', async () => {
  const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
  replaceRuntimeEnvironmentRevisions([host])
  const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
  const ptyId = toRemoteRuntimePtyId('term_123', wsl)
  const frames: number[] = []
  stubRuntimeEnvironmentBridge({
    subscribe: async (
      {
        selector,
        expectedEnvironmentPairingRevision
      }: { selector: string; expectedEnvironmentPairingRevision?: number },
      callbacks: RecordedRuntimeSubscriptionCallbacks
    ) => {
      expect(selector).toBe(wsl)
      expect(expectedEnvironmentPairingRevision).toBe(7)
      callbacks.onResponse({ ok: true, result: { type: 'ready' } })
      replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      return {
        unsubscribe() {},
        sendBinary(bytes: Uint8Array) {
          const frame = decodeTerminalStreamFrame(bytes)
          if (frame) {
            frames.push(frame.opcode)
          }
        }
      }
    }
  })
  await expect(subscribeToRuntimeTerminalData(ptyId, 'observer', () => {})).rejects.toThrow(
    /pairing changed|removed or replaced/
  )
  expect(frames).not.toContain(TerminalStreamOpcode.Subscribe)
})

it('lets a terminal reattach when a relay answers that it lost the host', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const transport = recordRuntimeSubscription()
  stubRuntimeEnvironmentBridge({
    subscribe: (...args: Parameters<typeof transport.subscribe>) => {
      const handle = transport.subscribe(...args)
      transport.respond({ ok: true, result: { type: 'ready' } })
      return handle
    }
  })
  const closes: unknown[] = []
  await subscribeToRuntimeTerminalData(
    toRemoteRuntimePtyId('term_123', 'server'),
    'observer',
    () => {},
    { onTransportClose: (event) => closes.push(event) }
  )
  transport.respond({
    ok: false,
    error: { code: 'remote_runtime_unavailable', message: 'The server connection was reset.' }
  })
  expect(closes).toEqual([{ recoverable: true }])
})

it('reattaches a terminal opened before its host was listed, whose input would never be sent', async () => {
  const transport = recordRuntimeSubscription()
  stubRuntimeEnvironmentBridge(transport)
  const closes: unknown[] = []
  const opened = getRemoteRuntimeTerminalMultiplexer('server').subscribeTerminal({
    terminal: 'term_123',
    client: { id: 'pane', type: 'desktop' },
    callbacks: {
      onData: () => {},
      onSnapshot: () => {},
      onTransportClose: (event) => closes.push(event)
    }
  })
  transport.respond({ ok: true, result: { type: 'ready' } })
  await opened
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  expect(closes).toEqual([{ recoverable: true }])
})

it.each(['end', 'error', 'close'])(
  'refuses a live tail lost to %s in the SnapshotEnd turn',
  async (type) => {
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
    const sendBinary = vi.fn()
    const transport = recordRuntimeSubscription({ sendBinary })
    const frames = createTerminalStreamFixtures({ getCallbacks: transport.callbacks, sendBinary })
    stubRuntimeEnvironmentBridge({
      subscribe: (...args: Parameters<typeof transport.subscribe>) => {
        const handle = transport.subscribe(...args)
        frames.emitMultiplexReady()
        return handle
      }
    })
    sendBinary.mockImplementationOnce(() => {
      frames.emitSnapshot(1, '')
      if (type === 'close') {
        transport.callbacks().onClose?.()
      } else {
        transport.respond({ ok: true, result: { type, streamId: 1, message: 'lost output' } })
      }
    })
    await expect(
      subscribeToRuntimeTerminalData(
        toRemoteRuntimePtyId('term_123', 'server'),
        'observer',
        () => {},
        {
          startAtLiveTail: true
        }
      )
    ).rejects.toThrow(/ended|closed|lost output/)
  }
)

it('stops one ended terminal from cutting off the others again on a host that closes shared streams', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const streams: RecordedRuntimeSubscriptionCallbacks[] = []
  stubRuntimeEnvironmentBridge({
    subscribe: async (_args: unknown, callbacks: RecordedRuntimeSubscriptionCallbacks) => {
      streams.push(callbacks)
      callbacks.onResponse({ ok: true, result: { type: 'ready' } })
      return { unsubscribe() {}, sendBinary() {} }
    }
  })
  const heard: string[] = []
  const watch = (terminal: string) =>
    subscribeToRuntimeTerminalData(toRemoteRuntimePtyId(terminal, 'server'), 'observer', () => {}, {
      onEnd: () => heard.push(`${terminal} ended`),
      onTransportClose: ({ recoverable }) => heard.push(`${terminal} cut ${recoverable}`)
    })
  const endOneTerminal = (stream: RecordedRuntimeSubscriptionCallbacks, streamId: number) => {
    stream.onResponse({ ok: true, result: { type: 'end', streamId, closedChannel: true } })
    stream.onClose?.()
  }
  await watch('exited')
  await watch('ended')
  await watch('live')
  // An older relay renumbers event ids; `subscribed` names the terminal each id stands for.
  for (const [streamId, terminal] of [
    [2, 'exited'],
    [3, 'ended'],
    [1, 'live']
  ]) {
    streams[0]!.onResponse({ ok: true, result: { type: 'subscribed', streamId, terminal } })
  }
  // A nested id is never renumbered.
  streams[0]!.onResponse({
    ok: true,
    result: { type: 'terminal-ended', ended: { streamId: 1, verdict: 'exited' } }
  })
  expect(heard.splice(0)).toEqual(['exited ended'])
  endOneTerminal(streams[0]!, 3)
  expect(heard).toEqual(['ended ended', 'live cut true'])

  await watch('live')
  await watch('ended')
  endOneTerminal(streams.at(-1)!, 77)
  expect(heard).toEqual(['ended ended', 'live cut true', 'ended ended'])
})

it('drops closed pane references without losing a reassigned relay id', async () => {
  const transport = recordRuntimeSubscription()
  stubRuntimeEnvironmentBridge(transport)
  const mux = new RemoteRuntimeTerminalMultiplexer('host', () => {})
  const ended: string[] = []
  const watch = (terminal: string) =>
    mux.subscribeTerminal({
      terminal,
      client: { id: terminal, type: 'desktop' },
      callbacks: {
        onData: () => {},
        onSnapshot: () => {},
        onEnd: () => ended.push(terminal)
      }
    })
  const first = watch('first')
  transport.respond({ ok: true, result: { type: 'ready' } })
  const pane = await first
  await watch('second')
  await watch('stalled')
  const acknowledge = (streamId: number, terminal: string) =>
    transport.respond({ ok: true, result: { type: 'subscribed', streamId, terminal } })
  acknowledge(7, 'first')
  acknowledge(1, 'first')
  acknowledge(7, 'second')
  acknowledge(9, 'stalled')
  pane.close()
  const ids = mux['eventStreamIds']
  expect([...ids['learned'].keys()]).toEqual([7, 9])
  expect(ids['idsByStream'].size).toBe(2)
  transport.respond({ ok: true, result: { type: 'end', streamId: 7 } })
  expect(ended).toEqual(['second'])
  mux['recoverStalledStream'](mux['streams'].values().next().value!)
  expect(ids['learned'].size).toBe(0)
  expect(ids['idsByStream'].size).toBe(0)
  expect(ids['streamsByTerminal'].size).toBe(0)
})
