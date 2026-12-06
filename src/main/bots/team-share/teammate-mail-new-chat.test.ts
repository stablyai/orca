// A teammate's agent mails the shared agent over the share: with `--chat new` the chat that opens is
// the teammate's own, in their list, whoever else their sending turn was answering.
import { afterEach, expect, it, vi } from 'vitest'
import { deliverPeerMailToBot } from '../../runtime/rpc/methods/orchestration/federation/peer-mail-bot-delivery'
import { readBotConversationActsFor } from '../bot-conversation-acts-for'
import { teammateTabListKey } from './teammate-rules'
import { bot } from './home-worker-start.test-support'
import { O, rig, settleTeammateRig, stubUserData, TEAMMATE } from './teammate-tabs.test-support'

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
})
