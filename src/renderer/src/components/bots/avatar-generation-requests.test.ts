// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { AvatarGenerationResult } from '../../../../shared/avatar-generation/avatar-generation-contract'

const mocks = vi.hoisted(() => ({
  uploadBotAvatar: vi.fn(),
  crop: vi.fn(() => 'CROPPED'),
  toast: vi.fn(),
  toastError: vi.fn(),
  generate: vi.fn(),
  cancel: vi.fn(async () => {})
}))

vi.mock('@/lib/bot-catalog', () => ({
  uploadBotAvatar: mocks.uploadBotAvatar
}))
vi.mock('sonner', () => ({ toast: Object.assign(mocks.toast, { error: mocks.toastError }) }))
// The real crop draws on a canvas, which happy-dom lacks.
vi.mock('./bot-avatar-intake', () => ({ avatarPngFromBlob: async () => mocks.crop() }))
vi.mock('./avatar-generation-capability-store', () => ({
  avatarGenerationApi: () => ({ generate: mocks.generate, cancel: mocks.cancel }),
  refreshAvatarCapability: vi.fn(),
  setAvatarAgentStatus: vi.fn(),
  useAvatarCapability: () => [{ agent: 'codex', status: 'ready' }]
}))

import { useGenerateFace } from './AvatarGenerateFace'
import {
  cancelAvatarRequest,
  handOffAvatarRequest,
  releaseAvatarRequest,
  resetAvatarRequestsForTests,
  setWaitingPicture,
  startAvatarRequest,
  stopBotPictureGeneration,
  useWaitingPicture,
  type AvatarRequestHost
} from './avatar-generation-requests'
import { rememberGeneratedPicture } from './generated-avatar-descriptions'
import { followedByPicture } from './use-new-bot-generate-face'
import { useNewBotPicture } from './use-new-bot-picture'

const IMAGE = { mimeType: 'image/png', base64: 'AAAA' }
const BOT_KEY = 'local\u0000b1'
const NEW_BOT_KEY = 'local\u0000b2'
const DRAFT_KEY = 'draft-1'
const FIRST = { png: 'FIRST', description: 'a fox' }
const SECOND = { png: 'SECOND', description: 'a fox' }

function bot(overrides: Partial<Bot> = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store reads only id, hostId, name and avatarRevision.
  return { id: 'b1', hostId: 'local', name: 'Scout', avatar: 'mascot:A1', ...overrides } as Bot
}

/** The next run's outcome, settled by the test. */
function nextRun(): (outcome: AvatarGenerationResult) => Promise<void> {
  let resolve: (outcome: AvatarGenerationResult) => void = () => {}
  mocks.generate.mockImplementationOnce(
    () => new Promise<AvatarGenerationResult>((done) => (resolve = done))
  )
  return async (outcome) => {
    resolve(outcome)
    await vi.waitFor(() => undefined)
    await new Promise((done) => setTimeout(done, 0))
  }
}

const made: AvatarGenerationResult = { ok: true, agent: 'codex', image: IMAGE }

function host() {
  return {
    landed: vi.fn<AvatarRequestHost['landed']>(),
    failed: vi.fn<AvatarRequestHost['failed']>(),
    ended: vi.fn<AvatarRequestHost['ended']>()
  }
}

function startFor(owner: Parameters<typeof startAvatarRequest>[0]['owner'], at = host()) {
  const id = startAvatarRequest({ description: 'a fox', agent: 'codex', owner, host: at })
  if (!id) {
    throw new Error('not started')
  }
  return { id, host: at }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((done) => setTimeout(done, 0))
  }
}

function waitingFor(key: string): unknown {
  return renderHook(() => useWaitingPicture(key)).result.current
}

/** The face a New bot dialog keeps, with its description typed. */
function draftFace() {
  const hook = renderHook(() =>
    useGenerateFace(() => {}, { owner: () => ({ kind: 'draft', key: DRAFT_KEY }) })
  )
  act(() => hook.result.current.setDescription('a fox'))
  return hook
}

describe('avatar generation requests', () => {
  beforeEach(() => {
    mocks.uploadBotAvatar.mockImplementation(async () => bot({ avatar: 'upload:abc' }))
  })
  afterEach(() => {
    cleanup()
    resetAvatarRequestsForTests()
    vi.clearAllMocks()
  })

  it("shows and cancels a bot's run from a picker mounted after it started", async () => {
    const face = () =>
      renderHook(() => useGenerateFace(() => {}, { owner: () => ({ kind: 'bot', bot: bot() }) }))
    const land = nextRun()
    const first = face()
    act(() => first.result.current.setDescription('a fox'))
    act(() => first.result.current.generate())
    first.unmount()

    const again = face()
    expect(again.result.current.run).toEqual({ kind: 'running', agent: 'codex' })
    act(() => again.result.current.setDescription('a cat'))
    act(() => again.result.current.generate())
    expect(mocks.generate).toHaveBeenCalledTimes(1)

    act(() => again.result.current.cancel())
    expect(again.result.current.run).toEqual({ kind: 'idle' })
    await land(made)
    expect(waitingFor(BOT_KEY)).toBeNull()
  })

  it("stops a bot's run with its picker closed, drops the late result, and lets the next run land", async () => {
    const landFirst = nextRun()
    const { id } = startFor({ kind: 'bot', bot: bot() })
    releaseAvatarRequest(id)

    stopBotPictureGeneration({ hostId: 'local', id: 'b1' })
    await landFirst(made)
    await flush()

    expect(mocks.cancel).toHaveBeenCalledWith({ requestId: id })
    expect(waitingFor(BOT_KEY)).toBeNull()
    expect(mocks.toast).not.toHaveBeenCalled()

    const landSecond = nextRun()
    startFor({ kind: 'bot', bot: bot() })
    await landSecond(made)
    await flush()

    expect(waitingFor(BOT_KEY)).toEqual({ png: 'CROPPED', description: 'a fox' })
  })

  it('stops a run with its picker open and puts that host back to idle', () => {
    nextRun()
    const { host: at } = startFor({ kind: 'bot', bot: bot() })

    stopBotPictureGeneration({ hostId: 'local', id: 'b1' })

    expect(at.ended).toHaveBeenCalledTimes(1)
    expect(at.failed).not.toHaveBeenCalled()
  })

  it("leaves another bot's run alone", async () => {
    const land = nextRun()
    startFor({ kind: 'bot', bot: bot({ id: 'b2' }) })

    stopBotPictureGeneration({ hostId: 'local', id: 'b1' })
    await land(made)
    await flush()

    expect(mocks.cancel).not.toHaveBeenCalled()
    expect(waitingFor(NEW_BOT_KEY)).toEqual({ png: 'CROPPED', description: 'a fox' })
  })

  it('tries again with the same description from a picker mounted later, unless text was typed', async () => {
    const face = () =>
      renderHook(() => useGenerateFace(() => {}, { owner: () => ({ kind: 'bot', bot: bot() }) }))
    const land = nextRun()
    const first = face()
    act(() => first.result.current.setDescription('a fox'))
    act(() => first.result.current.generate())
    first.unmount()

    const typed = face()
    act(() => typed.result.current.setDescription(''))
    const again = face()
    await act(async () => land(made))
    expect(typed.result.current.description).toBe('')
    expect(again.result.current.description).toBe('a fox')

    nextRun()
    act(() => again.result.current.generate())
    expect(mocks.generate).toHaveBeenCalledTimes(2)
    expect(mocks.generate).toHaveBeenLastCalledWith(
      expect.objectContaining({ description: 'a fox' })
    )
  })

  it('never uploads a finished picture by itself: it waits for its bot', async () => {
    const land = nextRun()
    const { host: at } = startFor({ kind: 'bot', bot: bot() })
    await land(made)
    await flush()
    expect(mocks.uploadBotAvatar).not.toHaveBeenCalled()
    expect(at.landed).toHaveBeenCalledTimes(1)
    expect(waitingFor(BOT_KEY)).toEqual({ png: 'CROPPED', description: 'a fox' })

    const landClosed = nextRun()
    const closed = startFor({ kind: 'bot', bot: bot({ id: 'b2' }) })
    releaseAvatarRequest(closed.id)
    await landClosed(made)
    await flush()
    expect(mocks.uploadBotAvatar).not.toHaveBeenCalled()
    expect(waitingFor(NEW_BOT_KEY)).toEqual({ png: 'CROPPED', description: 'a fox' })
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })

  it('keeps the waiting picture through a retry that fails or is canceled', async () => {
    setWaitingPicture(BOT_KEY, FIRST)

    const fail = nextRun()
    startFor({ kind: 'bot', bot: bot() })
    await fail({ ok: false, error: 'timed-out', agent: 'codex' })
    expect(waitingFor(BOT_KEY)).toBe(FIRST)

    const land = nextRun()
    const { id, host: at } = startFor({ kind: 'bot', bot: bot() })
    cancelAvatarRequest(id)
    await land(made)
    expect(mocks.cancel).toHaveBeenCalledWith({ requestId: id })
    expect(at.landed).not.toHaveBeenCalled()
    expect(waitingFor(BOT_KEY)).toBe(FIRST)
  })

  it('ends a run for a bot not yet made when its dialog goes', async () => {
    const land = nextRun()
    const { id } = startFor({ kind: 'draft', key: DRAFT_KEY })
    releaseAvatarRequest(id)
    await land(made)

    expect(mocks.cancel).toHaveBeenCalledWith({ requestId: id })
    expect(waitingFor(DRAFT_KEY)).toBeNull()
  })

  it.each(['before', 'after'])('hands a run that ends %s Create to the bot made', async (when) => {
    const land = nextRun()
    const { id } = startFor({ kind: 'draft', key: DRAFT_KEY })
    const handOff = handOffAvatarRequest(id, { hostId: 'local', name: 'Scout' })
    if (when === 'before') {
      await land(made)
    }
    handOff?.created(bot({ id: 'b2' }))
    releaseAvatarRequest(id)
    await land(made)
    await flush()

    expect(waitingFor(NEW_BOT_KEY)).toEqual({ png: 'CROPPED', description: 'a fox' })
    expect(waitingFor(DRAFT_KEY)).toBeNull()
    expect(mocks.uploadBotAvatar).not.toHaveBeenCalled()
  })

  it('gives a run that ended during Create back to the dialog when Create fails', async () => {
    const land = nextRun()
    const { id, host: at } = startFor({ kind: 'draft', key: DRAFT_KEY })
    const handOff = handOffAvatarRequest(id, { hostId: 'local', name: 'Scout' })
    await land(made)
    expect(at.landed).not.toHaveBeenCalled()
    handOff?.failed()

    expect(at.landed).toHaveBeenCalledTimes(1)
    expect(waitingFor(DRAFT_KEY)).toEqual({ png: 'CROPPED', description: 'a fox' })
  })

  it('keeps an undecided picture in the dialog until Create succeeds, then for the bot made', async () => {
    const { result, unmount } = draftFace()
    act(() => setWaitingPicture(DRAFT_KEY, FIRST))
    const target = { hostId: 'local' as const, name: 'Scout' }

    await act(
      async () => void (await followedByPicture(result.current, target)(Promise.resolve(null)))
    )
    const refused = followedByPicture(result.current, target)(Promise.reject(new Error('refused')))
    await expect(refused).rejects.toThrow('refused')
    expect(result.current.waiting).toBe(FIRST)

    // A retry still running at Create replaces it on the bot when it lands.
    mocks.crop.mockReturnValueOnce('SECOND')
    const land = nextRun()
    act(() => result.current.generate())
    await act(
      async () =>
        void (await followedByPicture(result.current, target)(Promise.resolve(bot({ id: 'b2' }))))
    )
    unmount()
    expect(waitingFor(NEW_BOT_KEY)).toBe(FIRST)
    await land(made)
    expect(waitingFor(NEW_BOT_KEY)).toEqual(SECOND)
    expect(waitingFor(DRAFT_KEY)).toBeNull()
  })

  it("drops a dialog's waiting picture as it resets or goes, and never a bot's", () => {
    const dialog = draftFace()
    act(() => setWaitingPicture(DRAFT_KEY, FIRST))
    act(() => dialog.result.current.reset())
    expect(waitingFor(DRAFT_KEY)).toBeNull()
    act(() => setWaitingPicture(DRAFT_KEY, FIRST))
    dialog.unmount()
    expect(waitingFor(DRAFT_KEY)).toBeNull()

    const button = renderHook(() =>
      useGenerateFace(() => {}, { owner: () => ({ kind: 'bot', bot: bot() }) })
    )
    act(() => setWaitingPicture(BOT_KEY, FIRST))
    button.unmount()
    expect(waitingFor(BOT_KEY)).toBe(FIRST)
  })

  it('keeps a generated picture waiting for the bot made when its upload is refused', async () => {
    const { result } = renderHook(() => useNewBotPicture({ colors: true, outfits: true }))
    rememberGeneratedPicture(FIRST.png, FIRST.description)
    act(() => result.current.onUpload(FIRST.png, 0))
    // Pictures made after Use push it out of the caption memory.
    Array.from({ length: 20 }, (_, i) => rememberGeneratedPicture(`P${i}`, 'x'))
    mocks.uploadBotAvatar.mockRejectedValueOnce(new Error('refused'))
    await result.current.saveUpload(bot({ id: 'b2' }))
    expect(waitingFor(NEW_BOT_KEY)).toEqual(FIRST)
  })
})
