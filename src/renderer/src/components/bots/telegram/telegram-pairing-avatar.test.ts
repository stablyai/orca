// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { prepareTelegramPairingAvatar } from './telegram-pairing-avatar'

const wantedMock = vi.fn<() => Promise<{ wanted: boolean; current: boolean }>>()
const drawMock = vi.fn<() => Promise<string | null>>()
const uploadMock = vi.fn<() => Promise<boolean>>()
let hostHasCapability = true

vi.mock('@/lib/bot-host-status', () => ({
  botHostHas: () => hostHasCapability
}))
vi.mock('../bot-slack-icon-raster', () => ({
  drawBotSlackIcon: () => drawMock()
}))
vi.mock('../bot-slack-icon-rpc', () => ({
  botSlackIconWanted: () => wantedMock(),
  uploadBotSlackIcon: () => uploadMock()
}))

function stubBot(overrides: Partial<Bot> = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot fields for pairing avatar prep
  return {
    id: 'bot-scout',
    hostId: 'local',
    avatar: 'mascot:A1',
    avatarColor: '#1f2126',
    avatarOutfit: null,
    ...overrides
  } as unknown as Bot
}

describe('prepareTelegramPairingAvatar', () => {
  afterEach(() => {
    wantedMock.mockReset()
    drawMock.mockReset()
    uploadMock.mockReset()
    hostHasCapability = true
    vi.restoreAllMocks()
  })

  it('draws and uploads a mascot icon when the host does not yet store the look', async () => {
    wantedMock.mockResolvedValueOnce({ wanted: true, current: true })
    drawMock.mockResolvedValueOnce('cG5n')
    uploadMock.mockResolvedValueOnce(true)

    await prepareTelegramPairingAvatar(stubBot())

    expect(wantedMock).toHaveBeenCalledTimes(1)
    expect(drawMock).toHaveBeenCalledTimes(1)
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('skips drawing when the host already stores the icon or when the avatar is not a mascot', async () => {
    wantedMock.mockResolvedValueOnce({ wanted: false, current: true })
    await prepareTelegramPairingAvatar(stubBot())
    expect(drawMock).not.toHaveBeenCalled()

    await prepareTelegramPairingAvatar(stubBot({ avatar: 'upload:v1' }))
    await prepareTelegramPairingAvatar(stubBot({ avatar: null }))
    await prepareTelegramPairingAvatar(stubBot({ avatar: '🚀' }))
    await prepareTelegramPairingAvatar(
      stubBot({ shareViewer: { accountId: 'acct-1', ownerName: 'Ada', teammates: [] } })
    )
    expect(wantedMock).toHaveBeenCalledTimes(1)
  })

  it('never throws if drawing or uploading fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    wantedMock.mockRejectedValueOnce(new Error('host offline'))
    await expect(prepareTelegramPairingAvatar(stubBot())).resolves.toBeUndefined()
  })
})
