import { afterEach, expect, it, vi } from 'vitest'
import { chatAppConnectorServices } from '#shared/bots/connectors/bot-connectors-chat'
import { wrongSourceRefusal } from '#shared/connectors/chat-app-registry'
import { conversationPlaceText } from '#shared/connectors/external-conversation-link'
import { buildNonSlackChatAppLines } from '../../main/bots/connectors/bot-preamble-chat-apps'
import { formatGroupHelp } from '../discovery/help'
import type { HandlerContext } from '../dispatch/dispatch'
import { TEAMS_COMMAND_SPECS } from '../specs/teams'
import { TEAMS_HANDLERS } from './teams'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const CHANNEL = '19:orchard@thread.tacv2'
const REF = `teams:${COMPANY}:${encodeURIComponent(CHANNEL)}`
const link = (host: string) =>
  `https://${host}/l/channel/${encodeURIComponent(CHANNEL)}/Orchard?groupId=1`

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function post(ref: string) {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  const calls: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat-app-cli accesses only call and isRemote.
  const client = {
    isRemote: false,
    call: async (method: string, params: unknown) => {
      calls.push([method, params])
      return { ok: true, result: { ok: true, result: { target: { ref: REF, label: 'Teams' } } } }
    }
  } as unknown as HandlerContext['client']
  const flags = new Map([
    ['ref', ref],
    ['text', 'The pears are ripe.']
  ])
  const refused: unknown = await TEAMS_HANDLERS['teams post']({
    flags,
    client,
    cwd: '/',
    json: false
  }).then(
    () => null,
    (error: unknown) => error
  )
  return { calls, refused, printed: printed.mock.calls.join('\n') }
}

it.each([
  ['a ref', REF],
  ['an id', CHANNEL],
  ['a link', link('teams.microsoft.com')],
  ['a link of the new address', link('teams.cloud.microsoft')]
])('posts in a channel named by %s', async (_, ref) => {
  const { calls, refused, printed } = await post(ref)
  expect(refused).toBeNull()
  expect(calls).toEqual([
    [
      'connector.act',
      {
        sessionId: 'session-1',
        source: 'teams',
        verb: 'post',
        ref,
        args: { text: 'The pears are ripe.', postId: expect.any(String) }
      }
    ]
  ])
  expect(printed).toContain(REF)
})

it('sends nothing for a place in another app', async () => {
  const { calls, refused } = await post('slack:T1:C1')
  expect(calls).toEqual([])
  expect(refused).toMatchObject({
    code: 'wrong_source',
    message: expect.stringContaining('`orca teams` works only in Microsoft Teams')
  })
})

it('is told to an assistant in Teams and to whoever asks for it by name, and stays out of other help', () => {
  expect(buildNonSlackChatAppLines('orca', ['teams']).join('\n')).toContain('`orca teams post`')
  expect(buildNonSlackChatAppLines('orca', ['discord']).join('\n')).not.toMatch(/teams/i)
  expect(formatGroupHelp(TEAMS_COMMAND_SPECS, ['teams'])).toContain('Post a new message')
  // Nor does another app's command send anybody there.
  expect(wrongSourceRefusal('slack', REF)?.message).toMatch(/Run `orca bot connectors`/)
  expect(TEAMS_COMMAND_SPECS.every(({ hidden }) => hidden)).toBe(true)
})

it('is in the list of what an assistant in Teams can use, and its threads are named by their channel', () => {
  const teamsCompanies = [{ companyId: COMPANY, state: 'installed' as const, since: 1 }]
  expect(chatAppConnectorServices({ teamsCompanies }, {})).toMatchObject([
    { source: 'teams', tool: 'orca teams', detail: 'posts in channels, replies in waking chats' }
  ])
  expect(conversationPlaceText({ source: 'teams', place: 'Harbor walk' })).toBe(
    'the Microsoft Teams thread in Harbor walk'
  )
})
