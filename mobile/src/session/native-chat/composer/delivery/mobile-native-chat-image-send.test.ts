import { expect, it } from 'vitest'
import { pasteMobileNativeChatImagePaths } from './mobile-native-chat-image-send'

it('stops at the first image the terminal refuses and reports the paste as failed', async () => {
  const pasted: string[] = []
  const complete = await pasteMobileNativeChatImagePaths({
    client: {
      sendRequest: async (method, params) => {
        const text = JSON.stringify(params)
        const image = /[abc]\.png/.exec(text)?.[0]
        if (method === 'terminal.send' && image) {
          pasted.push(image)
        }
        return {
          id: 'rpc',
          ok: true,
          result: { terminal: {}, send: { accepted: image !== 'b.png' } }
        }
      }
    },
    agent: 'claude',
    terminal: 'term-1',
    deviceToken: 'phone-1',
    imagePaths: ['/tmp/a.png', '/tmp/b.png', '/tmp/c.png'],
    followedByText: true
  })

  expect(complete).toBe(false)
  expect(pasted).toEqual(['a.png', 'b.png'])
})
