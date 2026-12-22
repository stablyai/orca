// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { readNativeChatInlineMedia } from './native-chat-inline-media-read'

afterEach(() => {
  Reflect.deleteProperty(window, 'api')
})

it('never reads a paired host file from this computer when its workspace is unknown', async () => {
  Reflect.set(window, 'api', {
    fs: {
      stat: async () => ({ size: 1, isDirectory: false }),
      readFile: async () => ({ content: '', isBinary: true, mediaUrl: 'orca-media://file/1' })
    }
  })
  await expect(
    readNativeChatInlineMedia(
      {
        target: { kind: 'environment', environmentId: 'host-1' },
        worktreeId: null,
        worktreePath: '/work'
      },
      '/work/demo.mp4'
    )
  ).resolves.toEqual({ status: 'failed' })
})
