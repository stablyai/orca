import { beforeEach, expect, it, vi } from 'vitest'
import { botTurnFor } from '../../../bots/bot-turn-for'
import type { RpcContext } from '../core'
import { BOT_FEISHU_LOCAL_METHODS } from './bots-feishu-local'

vi.mock('../../../bots/bot-turn-for', () => ({ botTurnFor: vi.fn() }))

const stage = BOT_FEISHU_LOCAL_METHODS.find(
  (method) => method.name === 'bots.feishuLocal.stageFile'
)!

function params(sessionId = 'session') {
  return stage.params!.parse({
    sessionId,
    name: 'report.txt',
    base64: Buffer.from('synthetic').toString('base64')
  })
}

function context(target: unknown, callerSessionId = 'session') {
  const stageFile = vi.fn(async () => {})
  const value = {
    runtime: {
      getExternalConversationSeam: () => ({ replyTarget: () => target }),
      feishuLocal: { stageFile }
    },
    orchestrationCaller: { sessionId: callerSessionId }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the caller, seam target and host stageFile.
  return { context: value as unknown as RpcContext, stageFile }
}

const target = {
  key: { source: 'feishu-local', externalId: 'external' },
  bot: { kind: 'bot', botId: 'bot-1' },
  turnId: 'turn-1',
  answerDeliveryId: 'om_delivery'
}

beforeEach(() => {
  vi.mocked(botTurnFor).mockReset()
})

it('rejects staged files unless the caller, owner turn, DM route and delivery stamp all match', async () => {
  const mismatched = context(target, 'other-session')
  await expect(stage.handler(params(), mismatched.context)).rejects.toThrow(
    'Only the owner’s active Feishu DM turn can stage a file'
  )

  vi.mocked(botTurnFor).mockResolvedValue('someone_else')
  const notOwner = context(target)
  await expect(stage.handler(params(), notOwner.context)).rejects.toThrow(
    'Only the owner’s active Feishu DM turn can stage a file'
  )

  vi.mocked(botTurnFor).mockResolvedValue('owner')
  const wrongRoute = context({
    ...target,
    key: { source: 'slack', externalId: 'external' }
  })
  await expect(stage.handler(params(), wrongRoute.context)).rejects.toThrow(
    'This session is not a linked Feishu bot conversation'
  )

  const missingStamp = { ...target, answerDeliveryId: undefined }
  const noStamp = context(missingStamp)
  await expect(stage.handler(params(), noStamp.context)).rejects.toThrow(
    'The active turn has no original Feishu delivery stamp'
  )

  for (const attempt of [mismatched, notOwner, wrongRoute, noStamp]) {
    expect(attempt.stageFile).not.toHaveBeenCalled()
  }
})
