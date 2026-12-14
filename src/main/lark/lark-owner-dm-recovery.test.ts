// The owner-DM send's own recovery: when a rejected chat may be retried, and what a concurrent
// re-save stops. A client double stands in for Lark here because the concurrency is the subject.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { LarkAppCredential } from './lark-credential-store'
import { LarkApiError, type LarkRestClient } from './lark-rest-client'
import { postToBotOwner, type LarkOwnerPostHost } from './lark-owner-dm'

const APP = 'cli_a1b2c3d4e5f60001'
const BOT = 'bot-scout'
const OWNER = 'ou_owner_ada'
const OTHER_OWNER = 'ou_owner_bea'
const OWNER_DM = 'oc_dm_ada'
const LEARNED = `oc_p2p_${OWNER}`
const INSTALLATION = 'install_1'
const UUID = 'run-result:run-1'

const CREDENTIAL: LarkAppCredential = {
  appId: APP,
  appSecret: 'sec_scout_1',
  region: 'lark',
  botId: BOT,
  ownerOpenId: OWNER,
  ownerChatId: OWNER_DM,
  installationId: INSTALLATION,
  updatedAt: new Date(0).toISOString()
}

const failSend = async (): Promise<{ messageId: string }> => {
  throw apiError(230034)
}

const apiError = (code: number): LarkApiError =>
  new LarkApiError({
    httpStatus: 400,
    code,
    apiMessage: 'refused',
    path: '/open-apis/im/v1/messages'
  })

type Send = { receiveIdType: string; receiveId: string; msgType: string; uuid?: string }

type Harness = {
  host: LarkOwnerPostHost
  sends: Send[]
  writes: {
    patch: Partial<LarkAppCredential>
    expected: (existing: LarkAppCredential) => boolean
  }[]
  stored: () => LarkAppCredential
}

function makeHarness(options: {
  send: (call: Send, attempt: number) => Promise<{ messageId: string; chatId?: string }>
  uploadFile?: () => Promise<{ fileKey: string }>
  /** Lands right after the plan's credential read, as a pairing or a re-save would. */
  landsAfterFirstRead?: LarkAppCredential
  /** What the re-read after the clear answers instead of the store, when it changed underneath. */
  reread?: LarkAppCredential | null
  /** The clear and the write-back are refused, as an unreadable store or a failed write would. */
  refusesWrites?: boolean
}): Harness {
  const state: {
    stored: LarkAppCredential
    sends: Send[]
    writes: Harness['writes']
    reads: number
  } = { stored: CREDENTIAL, sends: [], writes: [], reads: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the module under test reaches only linkedChat on the seam, and only for the bound-chat gate.
  const seam = { linkedChat: () => null } as unknown as ExternalConversationSeam
  const bot: Bot = makeTestBot({
    id: BOT,
    name: 'Scout',
    larkApps: [{ appId: APP, region: 'lark' }]
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: postToBotOwner reaches only sendMessage (and uploadFile for a long answer) on the client.
  const client = {
    sendMessage: async (call: Send) => {
      state.sends.push(call)
      return options.send(call, state.sends.length)
    },
    uploadFile: async () => {
      if (!options.uploadFile) {
        throw new Error('unexpected upload')
      }
      return options.uploadFile()
    }
  } as unknown as LarkRestClient
  const host: LarkOwnerPostHost = {
    isEnabled: () => true,
    deps: { getBots: () => [bot], seam: () => seam },
    credentialStore: {
      getApp: async () => {
        state.reads += 1
        if (state.reads === 1) {
          if (options.landsAfterFirstRead) {
            state.stored = options.landsAfterFirstRead
          }
          return CREDENTIAL
        }
        return options.reread === undefined ? state.stored : options.reread
      }
    },
    getRestClient: () => client,
    updateAppMetadata: async (_appId, patch, expected) => {
      state.writes.push({ patch, expected })
      if (options.refusesWrites || !expected(state.stored)) {
        return null
      }
      state.stored = { ...state.stored, ...patch }
      return state.stored
    }
  }
  return { host, sends: state.sends, writes: state.writes, stored: () => state.stored }
}

const post = (host: LarkOwnerPostHost, text = 'Owner message: hello.') =>
  postToBotOwner(host, { botId: BOT, text, uuid: UUID })

describe('recovering from a chat Lark no longer accepts', () => {
  it('retries the same message once by the owner’s open_id when only the chat was rejected', async () => {
    const h = makeHarness({
      send: async (call) => {
        if (call.receiveIdType === 'chat_id') {
          throw apiError(230034)
        }
        return { messageId: 'om_1', chatId: LEARNED }
      }
    })

    expect(await post(h.host)).toEqual({ ok: true, appId: APP, chatId: LEARNED })
    expect(h.sends.map((send) => [send.receiveIdType, send.receiveId])).toEqual([
      ['chat_id', OWNER_DM],
      ['open_id', OWNER]
    ])
    // The retry is the same post: one uuid, so Lark can dedupe a card it already took.
    expect(h.sends.map((send) => send.uuid)).toEqual([UUID, UUID])
    expect(h.stored().ownerChatId).toBe(LEARNED)
  })

  it('stops without a second send when the clear was not written', async () => {
    const h = makeHarness({
      // The write is not confirmed even though the field ended up gone: no retry without a clear.
      refusesWrites: true,
      reread: { ...CREDENTIAL, ownerChatId: undefined },
      send: failSend
    })

    expect(await post(h.host)).toMatchObject({ ok: false, refusal: 'send_failed' })
    expect(h.sends).toHaveLength(1)
    expect(h.stored().ownerChatId).toBe(OWNER_DM)
  })

  it('stops when a re-save replaced the credential before the clear', async () => {
    const h = makeHarness({
      // A new owner's pairing lands after this send planned for the previous owner.
      landsAfterFirstRead: {
        ...CREDENTIAL,
        ownerOpenId: OTHER_OWNER,
        ownerChatId: undefined
      },
      send: failSend
    })

    expect(await post(h.host)).toMatchObject({ ok: false, refusal: 'send_failed' })
    expect(h.sends).toHaveLength(1)
    expect(h.stored().ownerOpenId).toBe(OTHER_OWNER)
  })

  it('stops when a re-save replaced the credential between the clear and the retry', async () => {
    const h = makeHarness({
      reread: { ...CREDENTIAL, ownerOpenId: OTHER_OWNER, ownerChatId: 'oc_dm_bea' },
      send: failSend
    })

    expect(await post(h.host)).toMatchObject({ ok: false, refusal: 'send_failed' })
    // Nothing went to the old owner's open_id on the strength of the first read.
    expect(h.sends.map((send) => send.receiveIdType)).toEqual(['chat_id'])
  })

  it('never overwrites a chat a concurrent save learned for the same owner', async () => {
    const h = makeHarness({
      send: async (call) => {
        if (call.receiveIdType === 'chat_id') {
          throw apiError(230034)
        }
        return { messageId: 'om_1', chatId: LEARNED }
      }
    })
    await post(h.host)

    const writeBack = h.writes.at(-1)!
    expect(writeBack.patch).toEqual({ ownerChatId: LEARNED })
    const fresh = { ...CREDENTIAL, ownerChatId: undefined }
    expect(writeBack.expected(fresh)).toBe(true)
    // A chat learned meanwhile, another owner, or another installation means the write is not ours.
    expect(writeBack.expected({ ...fresh, ownerChatId: 'oc_dm_other' })).toBe(false)
    expect(writeBack.expected({ ...fresh, ownerOpenId: OTHER_OWNER })).toBe(false)
    expect(writeBack.expected({ ...fresh, installationId: 'install_2' })).toBe(false)
  })

  it('does not resend a long answer whose summary card already posted', async () => {
    const h = makeHarness({
      send: async (call) => {
        if (call.msgType === 'interactive') {
          return { messageId: 'om_card', chatId: OWNER_DM }
        }
        throw apiError(230034)
      },
      uploadFile: async () => ({ fileKey: 'file_1' })
    })

    const long = 'x'.repeat(40_000)
    expect(await post(h.host, long)).toMatchObject({ ok: false, refusal: 'send_failed' })
    // The card went out first, so the rejected file send is not a rejected chat: no open_id resend.
    expect(h.sends.map((send) => send.receiveIdType)).toEqual(['chat_id', 'chat_id'])
    expect(h.stored().ownerChatId).toBe(OWNER_DM)
  })
})
