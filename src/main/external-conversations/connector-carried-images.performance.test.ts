import { describe, expect, it } from 'vitest'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { NativeChatBlock } from '../../shared/native-chat/native-chat-types'
import { connectorAskerImages } from './connector-asker-images'
import { carriedImageSizer, reservedCarriedImages } from './connector-carried-images'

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

describe('carried connector image sizing', () => {
  it.each([100, 1000])(
    'does no stats for repeated IDs or full carries across %i owners',
    async (owners) => {
      let stats = 0
      const size = async () => {
        stats += 1
        return 10
      }
      const signal = new AbortController().signal
      const prompt = connectorAskerPrompt('slack', asker, undefined, {}, new Map([['F1', 1]]))
      const stage = connectorAskerImages({
        read: async () => {
          throw new Error('no new image to read')
        },
        store: async () => {
          throw new Error('no new image to store')
        }
      })
      for (let owner = 0; owner < owners; owner += 1) {
        const images: NativeChatBlock[] = Array.from({ length: 20 }, (_, index) => ({
          type: 'image-ref',
          path: `/store/${owner}/${index}.png`
        }))
        const repeated = reservedCarriedImages(
          [{ type: 'text', text: prompt }, images[0]!],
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
