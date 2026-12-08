import { describe, expect, it } from 'vitest'
import {
  SshMultiplexerTransportWriter,
  type MultiplexerTransport,
  type MultiplexerWriteSettlement
} from './ssh-multiplexer-transport-writer'

describe('SshMultiplexerTransportWriter synchronous drain during saturated liveness write', () => {
  it('clears saturation, settles prior drain waiters, and pumps queued frames when liveness write returns true after synchronous drain', () => {
    let drainCb: (() => void) | null = null
    const written: string[] = []
    const settlements: Record<string, MultiplexerWriteSettlement[]> = { A: [], B: [], L: [] }
    const saturations: boolean[] = []

    const transport: MultiplexerTransport = {
      write: (data) => {
        const label = data.toString('utf8')
        written.push(label)
        if (label === 'A') {
          return false
        }
        if (label === 'L') {
          drainCb?.()
          return true
        }
        return true
      },
      onData: () => {},
      onClose: () => {},
      onDrain: (cb) => {
        drainCb = cb
      }
    }

    const writer = new SshMultiplexerTransportWriter(
      transport,
      (error) => {
        throw error
      },
      (saturated) => saturations.push(saturated)
    )

    writer.enqueue(Buffer.from('A'), 'ordinary', (r) => settlements.A.push(r))
    writer.enqueue(Buffer.from('B'), 'ordinary', (r) => settlements.B.push(r))
    expect(written).toEqual(['A'])
    expect(settlements.A).toEqual([])

    writer.enqueue(Buffer.from('L'), 'liveness', (r) => settlements.L.push(r))

    expect(written).toEqual(['A', 'L', 'B'])
    expect(settlements.A).toEqual([{ outcome: 'accepted' }])
    expect(settlements.L).toEqual([{ outcome: 'accepted' }])
    expect(settlements.B).toEqual([{ outcome: 'accepted' }])
    expect(saturations).toEqual([true, false])
  })

  it('settles prior drain waiters when liveness write returns false after synchronous drain', () => {
    let drainCb: (() => void) | null = null
    const written: string[] = []
    const settlements: Record<string, MultiplexerWriteSettlement[]> = { A: [], B: [], L: [] }

    const transport: MultiplexerTransport = {
      write: (data) => {
        const label = data.toString('utf8')
        written.push(label)
        if (label === 'A') {
          return false
        }
        if (label === 'L') {
          drainCb?.()
          return false
        }
        return true
      },
      onData: () => {},
      onClose: () => {},
      onDrain: (cb) => {
        drainCb = cb
      }
    }

    const writer = new SshMultiplexerTransportWriter(transport, (error) => {
      throw error
    })

    writer.enqueue(Buffer.from('A'), 'ordinary', (r) => settlements.A.push(r))
    writer.enqueue(Buffer.from('B'), 'ordinary', (r) => settlements.B.push(r))
    writer.enqueue(Buffer.from('L'), 'liveness', (r) => settlements.L.push(r))

    expect(written).toEqual(['A', 'L', 'B'])
    expect(settlements.A).toEqual([{ outcome: 'accepted' }])
    expect(settlements.L).toEqual([{ outcome: 'accepted' }])
    expect(settlements.B).toEqual([{ outcome: 'accepted' }])
  })

  it('pumps queued frames after synchronous drain on transports with supportsWriteSettlement', () => {
    let drainCb: (() => void) | null = null
    const written: string[] = []

    const transport: MultiplexerTransport = {
      supportsWriteSettlement: true,
      write: (data) => {
        const label = data.toString('utf8')
        written.push(label)
        if (label === 'A') {
          return false
        }
        if (label === 'L') {
          drainCb?.()
          return false
        }
        return true
      },
      onData: () => {},
      onClose: () => {},
      onDrain: (cb) => {
        drainCb = cb
      }
    }

    const writer = new SshMultiplexerTransportWriter(transport, (error) => {
      throw error
    })

    writer.enqueue(Buffer.from('A'), 'ordinary')
    writer.enqueue(Buffer.from('B'), 'ordinary')
    writer.enqueue(Buffer.from('L'), 'liveness')

    expect(written).toEqual(['A', 'L', 'B'])
  })
})
