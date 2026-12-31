import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { chatAppConnectorServices } from '#shared/bots/connectors/bot-connectors-chat'
import { wrongSourceRefusal } from '#shared/connectors/chat-app-registry'
import { conversationPlaceText } from '#shared/connectors/external-conversation-link'
import { buildNonSlackChatAppLines } from '../../main/bots/connectors/bot-preamble-chat-apps'
import { formatGroupHelp } from '../discovery/help'
import type { HandlerContext } from '../dispatch/dispatch'
import { lookAroundCommandAllowed } from '../../main/bots/bot-look-around-policy'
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

async function run(verb: string, words: Record<string, string>, result: object) {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  const calls: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat-app-cli accesses only call and isRemote.
  const client = {
    isRemote: false,
    call: async (method: string, params: unknown) => {
      calls.push([method, params])
      return { ok: true, result: { ok: true, result } }
    }
  } as unknown as HandlerContext['client']
  const refused: unknown = await TEAMS_HANDLERS[`teams ${verb}`]({
    flags: new Map(Object.entries(words)),
    client,
    cwd: '/',
    json: false
  }).then(
    () => null,
    (error: unknown) => error
  )
  return { calls, refused, printed: printed.mock.calls.join('\n') }
}

const TARGET = { target: { ref: REF, label: 'Teams' } }
const post = (ref: string) => run('post', { ref, text: 'The pears are ripe.' }, TARGET)
const asked = (verb: string, ref: string, args: object) => [
  ['connector.act', { sessionId: 'session-1', source: 'teams', verb, ref, args }]
]

it('finds a channel by name, reads it, and reacts to a message it read', async () => {
  const match = { ref: REF, label: 'Orchard' }
  const found = await run('find', { query: 'Orchard' }, { matches: [match] })
  expect(found.calls).toEqual(asked('find', 'Orchard', {}))
  expect(found.printed).toBe(`${REF}  Orchard`)

  const message = { ref: `${REF}:1:2`, label: 'Bo: Ripe?', author: 'Bo', text: 'Ripe?', at: 2 }
  const page = { ...TARGET, messages: [message], before: message.ref }
  const read = await run('read', { ref: REF, limit: '5' }, page)
  expect(read.calls).toEqual(asked('read', REF, { limit: 5 }))
  expect(read.printed).toContain(message.ref)
  expect(read.printed).toContain('Bo wrote')
  expect(read.printed).toContain(`Older: --before ${message.ref}`)

  const reacted = await run('react', { ref: message.ref, emoji: '👍' }, TARGET)
  expect(reacted.calls).toEqual(asked('react', message.ref, { emoji: '👍' }))
})

it('saves the picture of a message with the command the message came with', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'teams-read-'))
  const bytes = Buffer.from('a pear')
  const headers = { 'x-orca-file-size': String(bytes.byteLength) }
  const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes, { headers }))
  try {
    const id = `0-eus-d4-${'a'.repeat(32)}.${'b'.repeat(16)}`
    const ref = `${REF}:1:1`
    const out = join(dir, 'pear.png')
    const url = 'https://cloud.example/files/teams'
    const { calls, refused, printed } = await run(
      'read',
      { ref, download: id, out },
      { ...TARGET, download: { id, name: 'picture.png', type: 'image/png', url, ticket: 'pass' } }
    )
    expect(refused).toBeNull()
    expect(calls).toEqual(asked('read', ref, { download: id, stream: true }))
    expect(String(fetched.mock.calls[0]?.[0])).toBe(url)
    expect(readFileSync(out).equals(bytes)).toBe(true)
    expect(printed).toBe(`Saved picture.png to ${out}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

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

it('posts a card, with its text as the first block, and says what is wrong with one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'teams-card-'))
  const file = join(dir, 'card.json')
  const card = { title: 'Pears', blocks: [{ type: 'divider' }] }
  try {
    writeFileSync(file, JSON.stringify(card))
    const { calls } = await run('post', { ref: REF, text: 'Ripe.', 'card-file': file }, TARGET)
    const blocks = [{ type: 'text', text: 'Ripe.' }, ...card.blocks]
    expect(calls).toEqual(
      asked('post', REF, { card: { title: 'Pears', blocks }, postId: expect.any(String) })
    )
    writeFileSync(file, JSON.stringify({ ...card, blocks: [{ type: 'button' }] }))
    const wrong = await run('post', { ref: REF, 'card-file': file }, TARGET)
    expect(wrong.calls).toEqual([])
    expect(wrong.refused).toMatchObject({ code: 'invalid_card' })
  } finally {
    rmSync(dir, { recursive: true })
  }
  const told = buildNonSlackChatAppLines('orca', ['teams']).join('\n')
  expect(told).toContain('`--card-file` posts a card')
  const parsed = TEAMS_COMMAND_SPECS.find(({ path }) => path.join(' ') === 'teams post')
  expect(parsed?.allowedFlags).toContain('card-file')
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
  expect(buildNonSlackChatAppLines('orca', ['teams']).join('\n')).toContain(
    "`orca teams find`, `read`, `post`, `react`, as yourself; a request for your owner's own tool covers that request only (`orca teams --help`; never post with it in the waking thread"
  )
  expect(buildNonSlackChatAppLines('orca', ['discord']).join('\n')).not.toMatch(/teams/i)
  expect(formatGroupHelp(TEAMS_COMMAND_SPECS, ['teams'])).toContain('Post a new message')
  // Nor does another app's command send anybody there.
  expect(wrongSourceRefusal('slack', REF)?.message).toMatch(/Run `orca bot connectors`/)
  expect(TEAMS_COMMAND_SPECS.every(({ hidden }) => hidden)).toBe(true)
})

it('lets a look around read there as in Slack, and change nothing', () => {
  const allowed = (command: string) => lookAroundCommandAllowed(command)
  for (const app of ['slack', 'teams']) {
    expect(allowed(`orca ${app} find Orchard`)).toBe(true)
    // A ref's % needs the quotes that the refusal asks for.
    for (const place of [`'${REF}'`, CHANNEL]) {
      expect(allowed(`orca ${app} read ${place}`)).toBe(true)
      expect(allowed(`orca ${app} read ${place} --download x`)).toBe(false)
      expect(allowed(`orca ${app} post ${place} hello`)).toBe(false)
      expect(allowed(`orca ${app} react ${place} tada`)).toBe(false)
    }
  }
})

it('is in the list of what an assistant in Teams can use, and its threads are named by their channel', () => {
  const teamsCompanies = [{ companyId: COMPANY, state: 'installed' as const, since: 1 }]
  expect(chatAppConnectorServices({ teamsCompanies }, {})).toMatchObject([
    {
      source: 'teams',
      tool: 'orca teams',
      detail: 'reads and posts in channels, replies in waking chats'
    }
  ])
  expect(conversationPlaceText({ source: 'teams', place: 'Harbor walk' })).toBe(
    'the Microsoft Teams thread in Harbor walk'
  )
})
