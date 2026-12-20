// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { readNativeChatInlineMedia } from './native-chat-inline-media-read'

const LOCAL = { target: { kind: 'local' as const }, worktreeId: 'wt-1', worktreePath: '/work' }

function stubFiles(stat: () => Promise<{ size: number; isDirectory: boolean }>): void {
  Reflect.set(window, 'api', {
    fs: {
      stat,
      readFile: async () => ({ content: '', isBinary: true, mediaUrl: 'orca-media://file/1' })
    }
  })
}

describe('readNativeChatInlineMedia', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'api')
  })

  it('plays a file up to 256 MB and no larger', async () => {
    stubFiles(async () => ({ size: 268_435_456, isDirectory: false }))
    await expect(readNativeChatInlineMedia(LOCAL, '/work/demo.mp4')).resolves.toEqual({
      status: 'ready',
      src: 'orca-media://file/1'
    })
    stubFiles(async () => ({ size: 268_435_457, isDirectory: false }))
    await expect(readNativeChatInlineMedia(LOCAL, '/work/demo.mp4')).resolves.toEqual({
      status: 'too-large'
    })
  })

  it('never reads a paired host file from this computer when its workspace is unknown', async () => {
    stubFiles(async () => ({ size: 1, isDirectory: false }))
    const paired = { ...LOCAL, target: { kind: 'environment' as const, environmentId: 'host-1' } }
    await expect(
      readNativeChatInlineMedia({ ...paired, worktreeId: null }, '/work/demo.mp4')
    ).resolves.toEqual({ status: 'failed' })
  })
})
