import { describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { NativeChatBlock } from '../../shared/native-chat/native-chat-types'
import { connectorAskerImages } from './connector-asker-images'
import { carriedImageSizer, reservedCarriedImages } from './connector-carried-images'
import { BoundedFifoSemaphore } from '../../shared/concurrency/bounded-fifo-semaphore'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import { connectorImageReference } from '../../shared/connector-attachment-positions'

const asker: ConnectorAsker = {
  text: '<@UBOT>',
  userId: 'U1',
  role: 'owner',
  place: { kind: 'public_channel', id: 'C1' },
  context: [],
  earlierOwn: {
    messages: [
      {
        text: '',
        at: 1,
        messageRef: 'slack:T1:C1:1.0:1.1',
        files: [{ id: 'F1', name: 'image.png', type: 'image/png' }]
      }
    ]
  }
}

it.each([100, 1000])(
  'bounds the optional staging waiters at %i owners and hands off FIFO',
  async (owners) => {
    const staging = new BoundedFifoSemaphore(4, 16)
    const holders = await Promise.all(
      Array.from({ length: 4 }, () => staging.acquire(new AbortController().signal))
    )
    const controllers = Array.from({ length: owners }, () => new AbortController())
    const listeners = controllers.map(({ signal }) => vi.spyOn(signal, 'addEventListener'))
    const admissions = controllers.map(({ signal }) => staging.acquire(signal))
    expect(await Promise.all(admissions.slice(16))).toEqual(Array(owners - 16).fill(null))
    expect(listeners.reduce((total, listener) => total + listener.mock.calls.length, 0)).toBe(16)
    for (const controller of controllers.slice(0, 14)) {
      controller.abort()
    }
    expect(await Promise.all(admissions.slice(0, 14))).toEqual(Array(14).fill(null))
    const order: number[] = []
    const survivors = [14, 15].map(async (index) => {
      const release = await admissions[index]
      expect(release).toBeTypeOf('function')
      order.push(index)
      release?.()
    })
    holders[0]?.()
    await Promise.all(survivors)
    expect(order).toEqual([14, 15])
    for (const release of holders.slice(1)) {
      release?.()
    }
  }
)

describe('carried connector image sizing', () => {
  it('keeps current images when older uploads fill all staging slots and waiters', async () => {
    const held = Promise.withResolvers<null>()
    const stop = new AbortController()
    const conversation = { source: 'slack', externalId: 'T1:C1:1.0:UBOT' }
    const stage = connectorAskerImages({
      read: async () => null,
      fetch: async () =>
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      store: async (name) => `/store/${name}`
    })
    const prep = { read: () => held.promise, signal: stop.signal, msLeft: () => 10_000 }
    const background = Array.from({ length: 20 }, () =>
      stage({ botId: 'B1', conversation, asker, signal: stop.signal, preparation: prep })
    )
    try {
      const signal = new AbortController().signal
      const images = await stage({
        botId: 'B2',
        conversation,
        signal,
        asker: {
          ...asker,
          text: '<@UBOT>\n[image: direct.png, file FD]',
          messageRef: 'slack:T1:C1:1.0:1.2'
        },
        preparation: {
          signal,
          msLeft: () => 10_000,
          read: async ({ fileId }) =>
            fileId === 'FD'
              ? {
                  ok: true,
                  value: {
                    ok: true,
                    result: {
                      download: {
                        name: 'direct.png',
                        url: 'https://fixture.invalid/direct',
                        ticket: 'fixture'
                      }
                    }
                  }
                }
              : null
        }
      })
      expect(images.map(({ path }) => path)).toEqual(['/store/direct.png'])
    } finally {
      stop.abort()
      held.resolve(null)
      await Promise.all(background)
    }
  })

  it.each([100, 1000])(
    'does no stats for repeated IDs or full carries across %i owners',
    async (owners) => {
      let stats = 0
      const size = async () => {
        stats += 1
        return 10
      }
      const signal = new AbortController().signal
      const stage = connectorAskerImages({
        read: async () => {
          throw new Error('no new image to read')
        },
        store: async () => {
          throw new Error('no new image to store')
        }
      })
      for (let owner = 0; owner < owners; owner += 1) {
        const path = `/store/${owner}/agent-session-attachments/00112233-4455-4677-8899-aabbccddeeff/image.png`
        const images: NativeChatBlock[] = Array.from({ length: 20 }, (_, index) => ({
          type: 'image-ref',
          path: index === 0 ? path : `/store/${owner}/${index}.png`
        }))
        const repeated = reservedCarriedImages(
          [
            {
              type: 'text',
              text: connectorAskerPrompt('slack', asker, undefined, {}, [
                connectorImageReference('F1', path)!
              ])
            },
            images[0]!
          ],
          signal,
          size
        )
        const full = reservedCarriedImages(images, signal, size)
        for (const space of [repeated, full]) {
          await stage({
            botId: 'B1',
            conversation: { source: 'slack', externalId: 'T1:C1:1.0:UBOT' },
            asker,
            signal,
            earlierSpace: () => space
          })
        }
        expect(repeated.positions.get('F1')).toBe(1)
      }
      expect(stats).toBe(0)
    }
  )

  it.each([100, 1000])(
    'keeps an eight-stat bound across %i stalled owners and lets a successor progress',
    async (owners) => {
      const running = Promise.withResolvers<{ size: number; isFile(): boolean }>()
      const file = { size: 22, isFile: () => true }
      const signals = Array.from({ length: owners }, () => new AbortController())
      let stats = 0
      const size = carriedImageSizer(async () => {
        stats += 1
        return await running.promise
      })
      const results = signals.map((controller, index) =>
        size(`/store/${index}/image.png`, controller.signal)
      )
      expect(stats).toBe(8)
      expect(await Promise.all(results.slice(8))).toEqual(Array(owners - 8).fill(Infinity))
      signals[0]!.abort()
      expect(await results[0]).toBe(Infinity)
      expect(await size('/store/blocked.png', new AbortController().signal)).toBe(Infinity)
      expect(stats).toBe(8)
      running.resolve(file)
      expect(await Promise.all(results.slice(1, 8))).toEqual(Array(7).fill(22))
      expect(await size('/store/successor.png', new AbortController().signal)).toBe(22)
      expect(stats).toBe(9)
    }
  )
})
