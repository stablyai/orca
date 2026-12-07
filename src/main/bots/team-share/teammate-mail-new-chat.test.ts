// A teammate's agent mails the shared agent over the share: with `--chat new` the chat that opens is
// the teammate's own everywhere (their list, the Chats person, their work, their workers' tabs),
// whoever else their sending turn was answering.
import { afterEach, expect, it, vi } from 'vitest'
import { deliverPeerMailToBot } from '../../runtime/rpc/methods/orchestration/federation/peer-mail-bot-delivery'
import { readBotConversationActsFor } from '../bot-conversation-acts-for'
import { teammateTabListKey } from './teammate-rules'
import { bot, sessionCreator, stampedDispatch } from './home-worker-start.test-support'
import {
  O,
  rig,
  SCOPE,
  settleTeammateRig,
  stubUserData,
  TEAMMATE
} from './teammate-tabs.test-support'
import { botShareChatIsTheirs } from './bot-share-chats'
import { workerTabPerson } from './chat-tab-person'
import { readWorkPeople } from './work-person'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

const MATE_LIST = teammateTabListKey(TEAMMATE)
// Someone in Slack the teammate's agent is answering while it sends.
const GUEST = { kind: 'person', source: 'slack', userId: 'U-guest', workspaceId: 'T-1', role: null }

let sequence = 0
/** Mail as the host admits it from a share's device (`teammate`), or from the owner's own computer. */
async function mail(
  r: Rig,
  teammate: typeof TEAMMATE | null,
  chat: 'new' | undefined,
  askers: unknown[]
): Promise<string> {
  stubUserData()
  vi.spyOn(r.runtime.bots, 'enabled').mockReturnValue(true)
  sequence += 1
  const messageId = `msg_${String(sequence).padStart(12, '0')}`
  const routed = await deliverPeerMailToBot(
    r.runtime,
    {
      conversationId: `peerconv_${String(sequence).padStart(12, '0')}`,
      messageId,
      to: `bot:${bot(r).name}`,
      senderLabel: "Mate's helper on Mate's Mac",
      subject: 'cut a build',
      type: 'question',
      ...(chat ? { chat } : {}),
      askers
    },
    'peer-fingerprint-mate',
    undefined,
    teammate
  )
  expect(routed).toBe('delivered')
  const to = r.runtime.getOrchestrationDb().getMessageById(messageId)?.to_handle ?? ''
  return to.slice('orca_session_id:'.length)
}

it("lists a teammate's `--chat new` chat as theirs, whoever else their agent was answering", async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const hostBefore = await r.hostChats()

  const plain = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }])
  const mixed = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }, GUEST])
  const home = await mail(r, TEAMMATE, undefined, [{ kind: 'owner' }, GUEST])
  const owners = await mail(r, null, 'new', [{ kind: 'owner' }])

  const person = (chat: string) => r.runtime.chatTabPersonOf(chat)
  expect({ plain: person(plain), mixed: person(mixed), owners: person(owners) }).toEqual({
    plain: MATE_LIST,
    mixed: MATE_LIST,
    owners: 'owner'
  })
  expect(home).toBe(r.homeOf())
  expect(r.mine().chats).toEqual([plain, mixed])
  expect(r.mineSaved()).toEqual([plain, mixed])
  expect(await r.hostChats()).toEqual([...hostBefore, owners])
  // The Slack person still gets their answer: the chat acts for them beside the teammate.
  expect(readBotConversationActsFor(r.runtime, mixed)?.actsFor).toEqual([
    {
      kind: 'person',
      source: 'orca',
      userId: TEAMMATE.accountId,
      name: 'Mate',
      role: 'member',
      workspaceId: null
    },
    GUEST
  ])
  expect(readBotConversationActsFor(r.runtime, owners)).toEqual({ actsFor: [{ kind: 'owner' }] })

  // A mixed chat from before requests named their sender: as it was, the owner's.
  const old = 'chat-old-mixed-0001'
  r.runtime.getOrchestrationDb().recordBotConversationActsFor(old, {
    actsFor: readBotConversationActsFor(r.runtime, mixed)!.actsFor
  })
  const MATE = { accountId: TEAMMATE.accountId }
  const chats = [plain, mixed, owners, old]
  /** Whose each chat is to every reader: the Chats person and the status row (`readWorkPeople`), the
   *  teammate's "mine" filter and Activity, and the tab of a worker the chat starts. */
  const whose = () => {
    const people = readWorkPeople(r.runtime, { chats: chats.map((chatId) => ({ chatId })) }).chats
    const mine = botShareChatIsTheirs(r.runtime, SCOPE)
    return Object.fromEntries(
      chats.map((chatId) => [
        chatId,
        {
          person: people.get(chatId),
          mine: mine(chatId),
          workerTab:
            chatId === old
              ? undefined
              : workerTabPerson(
                  r.runtime.bots.list(),
                  stampedDispatch(r, sessionCreator(chatId)),
                  r.workspace
                )
        }
      ])
    )
  }
  const theirs = { person: MATE, mine: true, workerTab: MATE_LIST }
  const ownerOwn = { person: 'owner', mine: false, workerTab: 'owner' }
  expect(whose()).toEqual({
    [plain]: theirs,
    [mixed]: theirs,
    [owners]: ownerOwn,
    [old]: { person: 'owner', mine: false, workerTab: undefined }
  })

  // Their share removed: the mixed chat falls back as their plain one does.
  r.profile.saveBot({
    ...bot(r),
    shares: bot(r).shares?.filter(
      (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
    )
  })
  const removed = { person: MATE, mine: true, workerTab: 'no-one' }
  expect(whose()).toMatchObject({ [plain]: removed, [mixed]: removed, [owners]: ownerOwn })
  expect({ plain: person(plain), mixed: person(mixed) }).toEqual({
    plain: 'no-one',
    mixed: 'no-one'
  })
})
