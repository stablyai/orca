import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import { fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import { LocalConnectorAdmission } from '../local-connectors/admission'
import { LocalConnectorPairingCodes } from '../local-connectors/pairing-codes'
import { DingTalkBridge } from './dingtalk-bridge'
import { DingTalkDiagnostics } from './dingtalk-diagnostics'
import { DingTalkHttp } from './dingtalk-http'
import { DingTalkMessageLedger } from './dingtalk-message-ledger'
import { DingTalkOpenApi } from './dingtalk-open-api'
import { DingTalkReplies } from './dingtalk-replies'
import { routeDingTalkMessage } from './dingtalk-router'

async function deliver(paused: boolean, text: string) {
  const directory = await mkdtemp(join(tmpdir(), 'orca-dingtalk-router-'))
  const bot = makeTestBot({ paused, dingtalkApp: { clientId: 'robot' } })
  const app = {
    botId: bot.id,
    clientId: 'robot',
    clientSecret: 'fixture',
    installationId: 'install',
    ownerStaffId: 'owner'
  }
  let notices = 0
  const api = new DingTalkOpenApi(
    new DingTalkHttp({
      fetch: async () => {
        notices += 1
        throw new Error('offline')
      }
    }),
    app
  )
  const ledger = new DingTalkMessageLedger(join(directory, 'messages.json'))
  const diagnostics = new DingTalkDiagnostics()
  const replies = new DingTalkReplies(app.installationId, api, ledger, () => null, diagnostics)
  const prompts: string[] = []
  const seam = fakeSeam().calls
  const bridge = new DingTalkBridge(
    () => ({
      ...seam,
      linkedChat: () => null,
      replyTarget: () => null,
      start: async (_host, conversation, _id, input) => {
        prompts.push(input.prompt)
        return { conversation, initial: { outcome: 'accepted' } }
      }
    }),
    () => ({}),
    () => ({ api, replies, ownerStaffId: app.ownerStaffId })
  )
  try {
    await routeDingTalkMessage({
      event: {
        msgtype: 'text',
        text: { content: text },
        msgId: 'msg',
        conversationId: 'dm',
        conversationType: '1',
        senderStaffId: 'owner',
        senderCorpId: 'org',
        chatbotCorpId: 'org'
      },
      current: () => ({ bot, app }),
      people: { remember: async () => {} },
      api,
      ledger,
      diagnostics,
      bridge,
      pairing: new LocalConnectorPairingCodes(),
      admission: new LocalConnectorAdmission('dingtalk'),
      bindOwner: async () => expect.fail('cannot replace an owner')
    }).catch(() => undefined)
    return { prompts, notices }
  } finally {
    bridge.stop()
    replies.stop()
    await rm(directory, { recursive: true, force: true })
  }
}

it('delivers ordinary pair-prefixed DMs from a paired owner', async () => {
  expect(await deliver(false, 'pair programming')).toEqual({
    prompts: ['pair programming'],
    notices: 0
  })
})

it('only tells the owner the bot is paused, without asking it', async () => {
  const { prompts, notices } = await deliver(true, 'summarize')
  expect(prompts).toEqual([])
  expect(notices).toBeGreaterThan(0)
})
