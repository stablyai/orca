import { Readable } from 'node:stream'
import { expect, it } from 'vitest'
import { RelayedProviderOutput } from '../../../provider-relay/relayed-provider-output'
import { CodexSharedServerKeep } from './codex-shared-server-keep'
import { codexSharedRelayAs } from './codex-shared-server-relay'
import { CodexSharedServerRouter } from './codex-shared-server-router'

it.each(['unfence', 'failed hand-off'])(
  'acks fenced output after %s, even after six asks',
  async (wake) => {
    const keep = new CodexSharedServerKeep({
      leases: new Set(),
      router: new CodexSharedServerRouter(
        () => [],
        () => {}
      ),
      physicalConnection: null,
      relayed: { chatKey: 'fenced-codex-test' },
      exited: false,
      ended: () => {},
      stop: async () => false
    })
    const relay = codexSharedRelayAs('fenced-codex-test', keep)
    const ackFloor = relay.markers?.ackFloor?.()
    const sent: number[] = []
    let due: (() => void) | null = null
    const output = new RelayedProviderOutput({
      stdout: new Readable({ read() {} }),
      durable: keep.durable,
      ...(ackFloor ? { ackFloor } : {}),
      ack: async (seq) => {
        sent.push(seq)
        return { ackedThrough: seq }
      },
      scheduleAck: (run) => {
        due = run
        return () => {
          due = null
        }
      }
    })
    await keep.fencedOpenWork()
    output.line('relayData', 1, 'one')
    for (let ask = 0; ask < 6; ask++) {
      await output.settle(true, 1)
    }
    expect(sent).toEqual([])
    expect(due).toBeNull()
    if (wake === 'unfence') {
      keep.unfence()
    } else {
      expect(await keep.handToDaemon(null)).toBe(false)
    }
    expect(due).toBeTypeOf('function')
    const runDue = (run: (() => void) | null) => run?.()
    runDue(due)
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    expect(sent).toEqual([1])
    expect(output.ackedThrough(1)).toBe(true)
    output.stop()
  }
)
