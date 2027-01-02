import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_SEND_NEW_CHAT_LAUNCH_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { formatBotChats } from '../../bots/bot-chats-format'
import type { RuntimeClient } from '../../runtime/client'
import type { RuntimeCallOptions } from '../../runtime/connection/types'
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

it.each([
  [
    'without --chat new',
    [
      ['to', 'bot:Docs'],
      ['type', 'handoff'],
      ['model', 'claude-sonnet-4-6']
    ],
    '--agent, --model, and --effort require --chat new.'
  ],
  [
    'with an existing chat id',
    [
      ['to', 'bot:Docs'],
      ['chat', 'chat:11111111-1111-4111-8111-111111111111'],
      ['type', 'handoff'],
      ['effort', 'high']
    ],
    '--agent, --model, and --effort require --chat new.'
  ],
  [
    'for a non-bot recipient',
    [
      ['to', 'dispatch:d1'],
      ['chat', 'new'],
      ['type', 'handoff'],
      ['agent', 'codex']
    ],
    '--agent, --model, and --effort require --to bot:<name> with --chat new.'
  ],
  [
    'with --type status',
    [
      ['to', 'bot:Docs'],
      ['chat', 'new'],
      ['type', 'status'],
      ['agent', 'codex']
    ],
    '--agent, --model, and --effort require --type handoff or --type question with --chat new.'
  ],
  [
    'with --on-client',
    [
      ['to', 'bot:Docs'],
      ['chat', 'new'],
      ['type', 'handoff'],
      ['on-client', 'mac-mini'],
      ['model', 'gpt-5.4']
    ],
    '--agent, --model, and --effort cannot be used with --on-client.'
  ],
  [
    'with --agent bot',
    [
      ['to', 'bot:Docs'],
      ['chat', 'new'],
      ['type', 'handoff'],
      ['agent', 'bot']
    ],
    '--agent bot is only for bot automations'
  ]
] as const)(
  'rejects --agent/--model/--effort %s before contacting the runtime',
  async (_label, extraFlags, expectedMessage) => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validation fails before any client call.
    const client = { call } as unknown as RuntimeClient
    const flags = new Map<string, string | boolean>([
      ['from', 'term_worker'],
      ['subject', 'Run triage'],
      ...extraFlags
    ])

    await expect(
      ORCHESTRATION_HANDLERS['orchestration send']({ flags, client, cwd: '/tmp', json: false })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(expectedMessage)
    })
    expect(call).not.toHaveBeenCalled()
  }
)

it('forwards --agent/--model/--effort for --chat new and prints resolved newChat fields in text and JSON', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(
    async (_method: string, params: Record<string, unknown>, options?: RuntimeCallOptions) => {
      const selection = options?.requestSelection?.paramsForStatus
      expect(selection).toBeTypeOf('function')
      expect(() => selection!({ capabilities: [] })).toThrow(
        "This Orca doesn't support --agent, --model, or --effort on orchestration send --chat new yet."
      )
      expect(
        selection!({ capabilities: [ORCHESTRATION_SEND_NEW_CHAT_LAUNCH_RUNTIME_CAPABILITY] })
      ).toBe(params)
      return {
        result: {
          message: { id: 'msg_1' },
          newChat: {
            chatId: '77777777-7777-4777-8777-777777777777',
            agent: 'codex',
            model: 'gpt-5.4',
            effort: 'high'
          }
        }
      }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test exercises call and requestSelection only.
  const client = { call } as unknown as RuntimeClient
  const baseFlags = [
    ['from', 'term_worker'],
    ['to', 'bot:Docs'],
    ['chat', 'new'],
    ['type', 'handoff'],
    ['subject', 'Triage inbox'],
    ['agent', 'codex'],
    ['model', 'gpt-5.4'],
    ['effort', 'high']
  ] as const

  await ORCHESTRATION_HANDLERS['orchestration send']({
    flags: new Map(baseFlags),
    client,
    cwd: '/tmp',
    json: false
  })
  expect(call).toHaveBeenCalledWith(
    'orchestration.send',
    expect.objectContaining({
      to: 'bot:Docs',
      chat: 'new',
      type: 'handoff',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    }),
    expect.any(Object)
  )
  expect(log.mock.lastCall?.[0]).toBe(
    'messageId=msg_1 chatId=chat:77777777-7777-4777-8777-777777777777 agent=codex model=gpt-5.4 effort=high'
  )

  await ORCHESTRATION_HANDLERS['orchestration send']({
    flags: new Map(baseFlags),
    client,
    cwd: '/tmp',
    json: true
  })
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toEqual({
    ok: true,
    result: {
      messageId: 'msg_1',
      chatId: 'chat:77777777-7777-4777-8777-777777777777',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    }
  })

  await ORCHESTRATION_HANDLERS['orchestration send']({
    flags: new Map<string, string | boolean>([...baseFlags, ['full', true]]),
    client,
    cwd: '/tmp',
    json: false
  })
  expect(log.mock.lastCall?.[0]).toBe(
    'Sent msg_1\nNew chat chat:77777777-7777-4777-8777-777777777777 (codex · gpt-5.4 · effort high)'
  )
})

it('renders per-chat agent, model and effort in orca bot chats output', () => {
  const rendered = formatBotChats(
    {
      bot: 'Docs',
      chats: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          title: 'Run codex triage',
          lastActivityAt: 1_700_000_000_000,
          lastAsked: null,
          lastSaid: null,
          agent: 'codex',
          model: 'gpt-5.4-mini',
          effort: 'low',
          home: false,
          self: false,
          closed: false
        }
      ]
    },
    undefined,
    1_700_000_060_000
  )
  expect(rendered).toContain('[codex · gpt-5.4-mini · effort low]')
})
