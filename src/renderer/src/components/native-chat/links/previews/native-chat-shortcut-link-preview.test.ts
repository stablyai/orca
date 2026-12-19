// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ConnectionStore from '@/lib/shortcut/shortcut-connection-store'
import type * as ShortcutPreview from './native-chat-shortcut-link-preview'

const story = { kind: 'story', story: { id: 123 } }

describe('Shortcut preview cache and connection state', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  async function setup(): Promise<{
    preview: typeof ShortcutPreview
    store: typeof ConnectionStore
    getStoryPreview: ReturnType<typeof vi.fn>
  }> {
    const getStoryPreview = vi.fn(async () => story)
    vi.stubGlobal('window', {
      api: { shortcut: { status: async () => ({ connected: true }), getStoryPreview } }
    })
    const store = await import('@/lib/shortcut/shortcut-connection-store')
    const preview = await import('./native-chat-shortcut-link-preview')
    return { preview, store, getStoryPreview }
  }

  it('asks Shortcut once when the first status answer arrives during the first hover', async () => {
    const { preview, store, getStoryPreview } = await setup()
    const reference = { storyId: 123, workspaceSlug: 'acme' }

    const first = preview.loadShortcutPreview(reference)
    store.refreshShortcutConnection()
    await first
    await new Promise((resolve) => setTimeout(resolve, 0))
    await preview.loadShortcutPreview(reference)

    expect(getStoryPreview).toHaveBeenCalledTimes(1)
  })

  it('forgets every cached story when a token is saved or removed', async () => {
    const { preview, store } = await setup()
    const reference = { storyId: 123, workspaceSlug: 'acme' }
    await preview.loadShortcutPreview(reference)
    expect(preview.readCachedShortcutPreview(reference)).toEqual(story)

    store.setShortcutConnected(false)

    expect(preview.readCachedShortcutPreview(reference)).toBeNull()
  })
})
