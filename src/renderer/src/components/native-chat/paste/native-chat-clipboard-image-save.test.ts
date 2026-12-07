// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { saveNativeChatClipboardImage } from './native-chat-clipboard-image-save'

vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: vi.fn(() => false)
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(isWebClientLocation).mockReturnValue(false)
})

function stubSave(...results: (string | null)[]) {
  const save = vi.fn(
    async (_args?: Parameters<typeof window.api.ui.saveClipboardImageAsTempFile>[0]) =>
      results.shift() ?? null
  )
  vi.stubGlobal('api', { ui: { saveClipboardImageAsTempFile: save } })
  return save
}

const eventImage = (): Blob => new Blob([new Uint8Array([7, 8, 9])], { type: 'image/png' })

describe('saveNativeChatClipboardImage on desktop', () => {
  it('saves the paste event image when the native clipboard holds none', async () => {
    const save = stubSave(null, '/pastes/event.png')
    const setNotice = vi.fn()
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local', stagingScope: 'pending-worktree-creation:c1' },
      { setNotice, eventImage: eventImage() }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: '/pastes/event.png' })
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[0][0]).toEqual({ forNativeChatDraft: true })
    const retry = save.mock.calls[1][0]
    expect(retry).toMatchObject({ forNativeChatDraft: true })
    expect(Array.from(retry?.eventImageBytes ?? [])).toEqual([7, 8, 9])
    expect(setNotice).not.toHaveBeenCalled()
  })

  it('keeps the native clipboard read when it finds the image', async () => {
    const save = stubSave('/pastes/native.png')
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local' },
      { setNotice: vi.fn(), eventImage: eventImage() }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: '/pastes/native.png' })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('reports the failed paste instead of dropping it silently when neither holds an image', async () => {
    const save = stubSave(null, null)
    const setNotice = vi.fn()
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local' },
      { setNotice, eventImage: eventImage() }
    )
    expect(saved).toEqual({ status: 'failed' })
    expect(save).toHaveBeenCalledTimes(2)
    expect(setNotice).toHaveBeenCalledWith('Image paste failed.', 'failed')
  })
})

describe('saveNativeChatClipboardImage on the web client', () => {
  it('sends the event image once and reports a save that finds none', async () => {
    vi.mocked(isWebClientLocation).mockReturnValue(true)
    const save = stubSave(null)
    const setNotice = vi.fn()
    const image = eventImage()
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local' },
      { setNotice, eventImage: image }
    )
    expect(saved).toEqual({ status: 'failed' })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][0]).toEqual({ forNativeChatDraft: true, eventImage: image })
    expect(setNotice).toHaveBeenCalledWith('Image paste failed.', 'failed')
  })
})
