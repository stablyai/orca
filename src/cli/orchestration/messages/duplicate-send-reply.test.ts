import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_HANDLERS } from '../orchestration-handlers'

afterEach(() => vi.restoreAllMocks())

const NEXT =
  "Orca cannot confirm that Docs received the first request. Check that send's own result and your mail for a reply before deciding whether to ask again."
const OLD_NEXT = 'Docs already has this request, so no second message was sent.'
const UNCONFIRMED =
  'An identical request was already made, so nothing new was sent. Orca has no message to show for it and cannot confirm the bot received it.'

// The host omits the message while the first send still opens its chat, which can fail: a crash invites a resend, and a claim of receipt leaves the sender waiting forever.
it.each([
  [[], false, NEXT, `${UNCONFIRMED}\nduplicate=true\nNext: ${NEXT}`],
  [['full'], false, NEXT, `${UNCONFIRMED}\nNext: ${NEXT}`],
  [[], false, OLD_NEXT, `${UNCONFIRMED}\nduplicate=true`],
  [['full'], false, OLD_NEXT, UNCONFIRMED],
  [[], true, OLD_NEXT, `{"ok":true,"result":{"duplicate":true,"next":"${OLD_NEXT}"}}`]
])(
  'prints a duplicate send that has no message: %j json=%s next=%s',
  async (view, json, next, expected) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const client = { call: async () => ({ result: { duplicate: true, next } }) }
    const flags = new Map<string, string | boolean>([
      ['from', 'term_worker'],
      ['to', 'bot:Docs'],
      ['type', 'question'],
      ['subject', 'Ready?'],
      ...view.map((flag): [string, boolean] => [flag, true])
    ])

    await ORCHESTRATION_HANDLERS['orchestration send']({
      flags,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with these flags only uses call.
      client: client as unknown as RuntimeClient,
      cwd: '/tmp',
      json
    })

    expect(log.mock.calls).toEqual([[expected]])
    expect(process.exitCode).toBeUndefined()
  }
)

it('refuses a whitespace-only --subject without sending and still sends real text', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(async () => ({ result: { message: { id: 'msg_1' } } }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with these flags only uses call.
  const client = { call } as unknown as RuntimeClient
  const baseFlags = [
    ['from', 'term_worker'],
    ['to', 'dispatch:d1'],
    ['body', 'do X']
  ] as const

  await expect(
    ORCHESTRATION_HANDLERS['orchestration send']({
      flags: new Map([...baseFlags, ['subject', '   ']]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'Missing required --subject'
  })
  expect(call).not.toHaveBeenCalled()

  await ORCHESTRATION_HANDLERS['orchestration send']({
    flags: new Map([...baseFlags, ['subject', '  do X  ']]),
    client,
    cwd: '/tmp',
    json: true
  })
  expect(call).toHaveBeenCalledWith(
    'orchestration.send',
    expect.objectContaining({ subject: '  do X  ' })
  )
})
