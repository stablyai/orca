// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { AvatarGenerationResult } from '../../../../shared/avatar-generation/avatar-generation-contract'

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  cancel: vi.fn(async () => {})
}))

// The real crop draws on a canvas, which happy-dom lacks.
vi.mock('./bot-avatar-intake', () => ({ avatarPngFromBlob: async () => 'CROPPED' }))
vi.mock('./avatar-generation-capability-store', () => ({
  avatarGenerationApi: () => ({ generate: mocks.generate, cancel: mocks.cancel }),
  setAvatarAgentStatus: vi.fn()
}))
vi.mock('./generated-avatar-descriptions', () => ({
  rememberGeneratedPicture: vi.fn()
}))

import {
  avatarRequestPending,
  cancelAvatarRequest,
  releaseAvatarRequest,
  resetAvatarRequestsForTests,
  startAvatarRequest,
  type AvatarRequestHost
} from './avatar-generation-requests'
import { noteBotPictureChoice } from './bot-picture-ops'

const IMAGE = { mimeType: 'image/png', base64: 'AAAA' }
const BOT_KEY = 'local\u0000b1'

function bot(overrides: Partial<Bot> = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store reads only id and hostId.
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

describe('avatar generation requests', () => {
  afterEach(() => {
    resetAvatarRequestsForTests()
    vi.clearAllMocks()
  })

  it('offers a generated picture to its open picker and never writes on its own', async () => {
    const land = nextRun()
    const { id, host: at } = startFor({ kind: 'bot', bot: bot() })

    await land(made)

    expect(at.landed).toHaveBeenCalledWith({ png: 'CROPPED', description: 'a fox' }, true)
    expect(avatarRequestPending(id)).toBe(false)
  })

  it('cancels on release for both bots and drafts, dropping late results and errors', async () => {
    const landBot = nextRun()
    const botRun = startFor({ kind: 'bot', bot: bot() })
    releaseAvatarRequest(botRun.id)
    expect(avatarRequestPending(botRun.id)).toBe(false)
    await landBot(made)
    expect(botRun.host.landed).not.toHaveBeenCalled()

    const failDraft = nextRun()
    const draftRun = startFor({ kind: 'draft', key: 'draft-1' })
    releaseAvatarRequest(draftRun.id)
    expect(avatarRequestPending(draftRun.id)).toBe(false)
    await failDraft({ ok: false, error: 'timed-out', agent: 'codex' })
    expect(draftRun.host.failed).not.toHaveBeenCalled()
  })

  it('cancels an in-flight run when a newer choice is made, suppressing late results and errors', async () => {
    const land = nextRun()
    const draftRun = startFor({ kind: 'draft', key: 'draft-1' })
    noteBotPictureChoice('draft-1')
    expect(avatarRequestPending(draftRun.id)).toBe(false)
    expect(draftRun.host.ended).toHaveBeenCalledTimes(1)
    await land(made)
    expect(draftRun.host.landed).not.toHaveBeenCalled()

    const fail = nextRun()
    const botRun = startFor({ kind: 'bot', bot: bot() })
    noteBotPictureChoice(BOT_KEY)
    expect(avatarRequestPending(botRun.id)).toBe(false)
    await fail({ ok: false, error: 'timed-out', agent: 'codex' })
    expect(botRun.host.failed).not.toHaveBeenCalled()
  })

  it('cancels on request and ignores the late result', async () => {
    const land = nextRun()
    const { id, host: at } = startFor({ kind: 'bot', bot: bot() })
    cancelAvatarRequest(id)
    expect(avatarRequestPending(id)).toBe(false)
    await land(made)

    expect(at.landed).not.toHaveBeenCalled()
  })
})
