// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { mascotAvatar, PICKABLE_BOT_MASCOT_IDS } from '../../../../../shared/bot-avatar'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
} {
  let resolve: (value: T) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  updateBotReporting: vi.fn(),
  uploadBotAvatar: vi.fn<() => Promise<Bot>>(),
  readHostBots: vi.fn(() => []),
  readBotAvatarPng: vi.fn(async () => null),
  pastedAvatarSource: vi.fn(),
  avatarPngFromBlob: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError }
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/lib/bot-catalog', () => ({
  uploadBotAvatar: mocks.uploadBotAvatar,
  readHostBots: mocks.readHostBots,
  readBotAvatarPng: mocks.readBotAvatarPng
}))
vi.mock('@/lib/bot-host-refresh', () => ({
  beginBotHostUpdate: () => () => {}
}))
vi.mock('@/components/bots/bot-avatar-image', () => ({
  useBotAvatarLook: () => ({ src: null, outfit: null, held: false })
}))
vi.mock('../bot-update-reporting', () => ({
  updateBotReporting: mocks.updateBotReporting
}))
vi.mock('../bot-avatar-intake', () => ({
  BotAvatarIntakeFailure: class BotAvatarIntakeFailure extends Error {},
  pastedAvatarSource: mocks.pastedAvatarSource,
  avatarPngFromBlob: mocks.avatarPngFromBlob
}))
vi.mock('../BotPictureIntakeLine', () => ({
  useIntakeErrorMessage: () => () => 'error'
}))

import { useBotPicturePaste } from './use-bot-picture-paste'

function makeBot(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks read only these fields.
  return {
    id: 'b1',
    hostId: 'local',
    name: 'Scout',
    avatar: mascotAvatar(PICKABLE_BOT_MASCOT_IDS[0]),
    avatarColor: null
  } as Bot
}

function makePasteEvent(): React.ClipboardEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal clipboard event stub for the handler.
  return {
    target: document.createElement('div'),
    clipboardData: {},
    preventDefault: vi.fn()
  } as unknown as React.ClipboardEvent
}

describe('useBotPicturePaste', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('shows Picture updated toast only after the upload succeeds', async () => {
    const upload = deferred<Bot>()
    mocks.pastedAvatarSource.mockReturnValue(new Blob(['png'], { type: 'image/png' }))
    mocks.avatarPngFromBlob.mockResolvedValue('cG5n')
    mocks.uploadBotAvatar.mockReturnValue(upload.promise)

    const { result } = renderHook(() => useBotPicturePaste(makeBot()))
    await act(async () => {
      result.current(makePasteEvent())
      await Promise.resolve()
    })

    expect(mocks.uploadBotAvatar).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    await act(async () => {
      upload.resolve(makeBot())
      await upload.promise
    })

    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'Picture updated',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Undo' })
      })
    )
  })

  it('does not show Picture updated toast when the upload fails', async () => {
    const upload = deferred<Bot>()
    mocks.pastedAvatarSource.mockReturnValue(new Blob(['png'], { type: 'image/png' }))
    mocks.avatarPngFromBlob.mockResolvedValue('cG5n')
    mocks.uploadBotAvatar.mockReturnValue(upload.promise)

    const { result } = renderHook(() => useBotPicturePaste(makeBot()))
    await act(async () => {
      result.current(makePasteEvent())
      await Promise.resolve()
    })

    expect(mocks.uploadBotAvatar).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    await act(async () => {
      upload.reject(new Error('upload failed'))
      await upload.promise.catch(() => {})
    })

    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })
})
