// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { seedCommittedAttachmentImageBlob } from '@/components/editor/document-images/local-image-src-seed'
import { saveNativeChatClipboardImage } from './native-chat-clipboard-image-save'

vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: vi.fn(() => false)
}))

vi.mock('@/components/editor/document-images/local-image-src-seed', () => ({
  seedCommittedAttachmentImageBlob: vi.fn()
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(isWebClientLocation).mockReturnValue(false)
  vi.mocked(seedCommittedAttachmentImageBlob).mockReset()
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
  it('saves the paste event image, not a newer image read from the clipboard later', async () => {
    const save = vi.fn(
      async (args?: Parameters<typeof window.api.ui.saveClipboardImageAsTempFile>[0]) =>
        args?.eventImageBytes ? '/pastes/event.png' : '/pastes/newer-clipboard.png'
    )
    vi.stubGlobal('api', { ui: { saveClipboardImageAsTempFile: save } })
    const setNotice = vi.fn()
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local', stagingScope: 'pending-worktree-creation:c1' },
      { setNotice, eventImage: eventImage() }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: '/pastes/event.png' })
    expect(save).toHaveBeenCalledTimes(1)
    const args = save.mock.calls[0][0]
    expect(args).toMatchObject({ forNativeChatDraft: true })
    expect(Array.from(args?.eventImageBytes ?? [])).toEqual([7, 8, 9])
    expect(setNotice).not.toHaveBeenCalled()
  })

  it('reads the clipboard when the paste event image is not PNG', async () => {
    const save = stubSave('/pastes/native.png')
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local' },
      { setNotice: vi.fn(), eventImage: new Blob([new Uint8Array([1])], { type: 'image/heic' }) }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: '/pastes/native.png' })
    expect(save.mock.calls).toEqual([[{ forNativeChatDraft: true }]])
  })

  it('saves a non-PNG paste event image when the clipboard holds none', async () => {
    const save = stubSave(null, '/pastes/event.jpg')
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local' },
      { setNotice: vi.fn(), eventImage: new Blob([new Uint8Array([4, 5])], { type: 'image/jpeg' }) }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: '/pastes/event.jpg' })
    expect(save.mock.calls[0][0]).toEqual({ forNativeChatDraft: true })
    expect(Array.from(save.mock.calls[1][0]?.eventImageBytes ?? [])).toEqual([4, 5])
  })

  it('reports the failed paste instead of dropping it silently when no image is saved', async () => {
    const save = stubSave(null)
    const setNotice = vi.fn()
    const saved = await saveNativeChatClipboardImage(
      { kind: 'local' },
      { setNotice, eventImage: eventImage() }
    )
    expect(saved).toEqual({ status: 'failed' })
    expect(save).toHaveBeenCalledTimes(1)
    expect(setNotice).toHaveBeenCalledWith('Image paste failed.', 'failed')
  })

  it('saves paired-host images into the local paste folder without seeding when stageLocally is true', async () => {
    const save = stubSave('/pastes/drawn-note.png')
    const setNotice = vi.fn()
    const png = new Uint8Array([137, 80, 78, 71])
    const saved = await saveNativeChatClipboardImage(
      { kind: 'runtime-session', environmentId: 'paired', pairingRevision: 1, sessionId: 's1' },
      { setNotice, png, fileName: 'drawn-note.png', stageLocally: true }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: '/pastes/drawn-note.png' })
    expect(save).toHaveBeenCalledTimes(1)
    const args = save.mock.calls[0][0]
    expect(args).toEqual({
      forNativeChatDraft: true,
      png,
      fileName: 'drawn-note.png'
    })
    expect(args).not.toHaveProperty('forStructuredChat')
    expect(args).not.toHaveProperty('agentSessionAttachment')
    expect(args).not.toHaveProperty('runtimeEnvironmentId')
    expect(seedCommittedAttachmentImageBlob).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalled()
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

  it('holds paired-host images as browser attachment files when stageLocally is true', async () => {
    vi.mocked(isWebClientLocation).mockReturnValue(true)
    const save = stubSave('browser-file:1')
    const setNotice = vi.fn()
    const png = new Uint8Array([137, 80, 78, 71])
    const saved = await saveNativeChatClipboardImage(
      { kind: 'runtime-session', environmentId: 'paired', pairingRevision: 1, sessionId: 's1' },
      { setNotice, png, fileName: 'drawn-note.png', stageLocally: true }
    )
    expect(saved).toEqual({ status: 'saved', tempPath: 'browser-file:1' })
    expect(save).toHaveBeenCalledTimes(1)
    const args = save.mock.calls[0][0]
    expect(args).toEqual({
      forNativeChatDraft: true,
      forStructuredChat: true,
      png,
      fileName: 'drawn-note.png'
    })
    expect(args).not.toHaveProperty('agentSessionAttachment')
    expect(args).not.toHaveProperty('runtimeEnvironmentId')
    expect(seedCommittedAttachmentImageBlob).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalled()
  })
})
