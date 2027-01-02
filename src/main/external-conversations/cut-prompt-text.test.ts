// Nobody may approve something that isn't on the card, or whose missing words the card doesn't tell of.
import { expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { KIMI_ACP_DIALECT } from '../acp/acp-dialects/kimi-dialect'
import { acpPermissionPresentation } from '../acp/requests/acp-timeline-requests'
import { codexApprovalItem } from '../codex/structured/prompts/codex-structured-prompt-items'
import { imessageChoice } from '../imessage/imessage-prompt'
import { buildPromptCard, cardFits } from '../lark/lark-cards'
import { postLarkPromptCard } from '../lark/lark-prompt-delivery'
import { postTelegramPrompt } from '../telegram/telegram-prompt-format'
import type { ConversationChat } from './external-conversation-chat'
import { pendingChatPrompt } from './external-conversation-chat-prompts'

const LINE = '… (truncated)'
const said = (text: string): number => text.split(LINE).length - 1
const APPS = ['slack', 'telegram', 'lark', 'imessage'] as const
type App = (typeof APPS)[number] | 'discord'
const options = [
  { id: 'allow', label: 'Allow' },
  { id: 'deny', label: 'Deny' }
]
const approval = (command: string, description?: string, more = {}) => ({
  kind: 'approval',
  title: 'Bash',
  toolName: 'Bash',
  detail: JSON.stringify({ command, ...more }),
  description,
  options
})
const question = (text: string) => ({ kind: 'question', question: text, options })

/** The words a person sees in the app; for Slack, what the cloud is given. */
async function shownIn(source: App, body: object): Promise<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pending prompt reads only the published item here.
  const chat = {
    publishedWork: () => ({ actionablePrompts: [{ itemId: 'p-1', body }] })
  } as unknown as ConversationChat
  const link: ExternalConversationLink = {
    source,
    externalId: 'x',
    sessionId: 's-1',
    agent: 'claude',
    paneKey: 'chat:s-1',
    createdAt: 1
  }
  const prompt = { ...pendingChatPrompt(chat, link)!, raisedBy: 'conversation' as const }
  let shown = ''
  if (source === 'telegram') {
    const client = {
      sendMessage: async (message: { text: string }) => {
        shown = message.text
        return { message_id: 1 }
      }
    }
    const noted = { addMessageToThread: async () => {}, clearSilentPosts: async () => {} }
    const [api, store, target] = [client, noted, { chatId: 5 }]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: posting a prompt only sends and notes the message.
    await postTelegramPrompt(api as never, store as never, target as never, 'x', prompt)
    expect(shown.length).toBeLessThanOrEqual(4096)
  } else if (source === 'lark') {
    const send = async ({ content }: { content: ReturnType<typeof buildPromptCard> }) => {
      expect(cardFits(content)).toBe(true)
      shown = String(content.body.elements[0]!.content)
      return { messageId: 'om_1' }
    }
    const target = { appId: 'cli_1', chatId: 'oc_1', receiveIdType: 'chat_id', isGroup: false }
    const client = { sendMessage: send, replyMessage: send }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: posting a prompt only sends.
    await postLarkPromptCard(client as never, target as never, 'x', prompt, new Set())
  } else if (source === 'imessage') {
    shown = imessageChoice(prompt)?.text ?? ''
  } else {
    shown =
      prompt.kind === 'approval'
        ? prompt.summary!
        : prompt.kind === 'question'
          ? prompt.question
          : ''
  }
  if (prompt.kind === 'approval') {
    expect(Buffer.byteLength(prompt.summary!)).toBeLessThanOrEqual(1500)
  }
  return shown.replaceAll('\u2060', '')
}

it.each(['truncated', '(truncated)', 'rest', 'Open', 'Orca', 'npm test'])(
  'shows the command %s under a long description, and says that words are missing',
  async (command) => {
    for (const source of APPS) {
      // Each names the command, or a longer word that starts like it, where a cut could fall.
      const upToCut = 'x'.repeat(1483 - command.length)
      for (const long of [
        'It cleans up. '.repeat(200),
        `Runs ${command} once. ${'It cleans up. '.repeat(200)}`,
        `${upToCut} ${command}of first, then ${command} in the folder.`
      ]) {
        const shown = await shownIn(
          source,
          approval(command, long, { dangerouslyDisableSandbox: true })
        )
        const lines = shown.replace(LINE, '').split('\n')
        expect(lines).toContain(command)
        expect(lines).toContain('{"dangerouslyDisableSandbox":true}')
        expect(said(shown)).toBe(1)
      }
    }
  }
)

it('keeps a prompt that fits as it is', async () => {
  const text = 'Which one?  \n```\nls\n\n'
  expect(await shownIn('slack', question(text))).toBe(text)
  expect(await shownIn('slack', approval('ls -la', 'Lists files.'))).toBe(
    '```\nls -la\n```\n\nLists files.'
  )
  expect(await shownIn('telegram', approval('ls -la', 'Runs ls -la.'))).toBe('Bash\n\nRuns ls -la.')
})

/** As an agent sends it that names the command in the title or in a sentence. */
const requested = (toolCall: object) => ({
  sessionId: 's-1',
  toolCall: { toolCallId: 'c-1', kind: 'execute', ...toolCall },
  options: [
    { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
  ]
})

const savedInput = (body: object): { command?: string; otherArguments?: string } =>
  JSON.parse('detail' in body ? String(body.detail) : '')

it('shows a command exactly, whichever agent asks and whatever its description says', async () => {
  const command = "echo '**sample**' \\ "
  const codex = (params: object) =>
    codexApprovalItem({ method: 'item/commandExecution/requestApproval', params, detail: null })
  const openCode = (rawInput: { command: string; why?: string }) => {
    const title = rawInput.command.trim()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a request reads only the name and input of the call.
    const call = { name: title, input: rawInput } as AgentJournalToolCallItem
    return acpPermissionPresentation(requested({ title, rawInput }), undefined, () => call).body
  }
  const kimi = `Requesting approval to run command: ${command}`
  const content = [{ type: 'content', content: { type: 'text', text: kimi } }]
  const asked = [
    codex({ command, availableDecisions: ['accept', 'cancel'] }),
    ...[
      command.trim(),
      `Runs ${command.trim()} once.`,
      'Example\n```',
      'See ``` here',
      'A\r~~~'
    ].map((description) => approval(command, description)),
    openCode({ command }),
    KIMI_ACP_DIALECT.request!('session/request_permission', requested({ title: 'Shell', content }))!
      .body
  ]
  for (const body of asked) {
    for (const source of ['slack', 'discord', 'lark'] as const) {
      const shown = await shownIn(source, body)
      expect(endsInCodeBlock(shown)).toBe(false)
      // Outside a block these apps take the stars for bold type.
      expect(shown).toMatch(/^```\n(?:run command: )?echo '\*\*sample\*\*' \\ \n```(?:\n\n|$)/)
    }
    expect(await shownIn('telegram', body)).toContain(command.trim())
    expect(await shownIn('imessage', body)).toContain(command.trim())
  }
  const lines = 'echo "**a**"\necho "b"'
  const long = openCode({ why: 'x'.repeat(131_072), command: lines })
  const shown = await shownIn('slack', long)
  expect(shown).toMatch(/^```\necho "\*\*a\*\*"\necho "b"\n\{"otherArguments":/)
  expect(said(shown)).toBe(1)
  // Saved for Orca's own card: the command whole, the rest cut as ever.
  const saved = savedInput(long)
  expect(saved.command).toBe(lines)
  expect(saved.otherArguments).toMatch(/^\{"why":"x+\u2026$/)
  expect(saved.otherArguments).toHaveLength(4001)
  const huge = openCode({ command: `ls ${'x'.repeat(131_072)}` })
  expect(savedInput(huge).command).toMatch(/x\n\[Orca: output truncated/)
  expect(said(await shownIn('slack', huge))).toBe(1)
  const other = acpPermissionPresentation(requested({ rawInput: { url: 'https://example.com' } }))
  expect(other.body).not.toHaveProperty('toolName')
})

it('leaves plans and other approvals as they are', async () => {
  const text = '# Plan\n\n**First** this.'
  const plan = { ...approval('ls'), detail: text, subject: { kind: 'plan' } }
  const changes = { ...approval('ls'), title: 'Apply file changes?', toolName: undefined }
  expect(await shownIn('slack', plan)).toBe(text)
  expect(await shownIn('slack', { ...changes, detail: text })).toBe(text)
})

it('shows a long command whole when only its description says it again', async () => {
  const command = `echo ${'x'.repeat(1467)}`
  const shown = await shownIn('slack', approval(command, `Runs ${command} once.`))
  expect(shown).toBe(`\`\`\`\n${command}\n\`\`\`\n\nRuns this once.`)
  const cut = await shownIn('slack', approval('ls \\ ', 'It cleans up. '.repeat(200)))
  expect(cut).toMatch(/^```\nls \\ \n```\n\nIt cleans up\./)
})

it('ends a Lark card with the line once, under long choices that look alike', () => {
  const alike = [1, 2].map((n) => ({ id: `${n}`, label: `${'z'.repeat(1000)}${n}` }))
  for (const body of ['x'.repeat(22_000), `ls\n${LINE}`, `${'x'.repeat(22_000)}\n${LINE}`]) {
    const card = buildPromptCard({
      promptId: 'p',
      kind: 'question',
      title: 'Q',
      body,
      options: alike
    })
    const shown = String(card.body.elements[0]!.content)
    expect(cardFits(card)).toBe(true)
    expect(said(shown)).toBe(1)
    expect(shown.endsWith(`\n${LINE}`)).toBe(true)
  }
})

function endsInCodeBlock(text: string): boolean {
  let open = 0
  for (const line of text.split('\n')) {
    const run = /^ {0,3}(`{3,})/.exec(line)?.[1].length ?? 0
    const rest = line.trim().slice(run)
    if (!open && run && !rest.includes('`')) {
      open = run
    } else if (open && run >= open && !rest) {
      open = 0
    }
  }
  return open > 0
}

it('shows a command that fits in every app, and says once exactly when words are missing', async () => {
  const pieces = [
    'copy folder a to b && ',
    'Größe 😀 ',
    '\n',
    '   \n',
    ' in ``` a line ',
    '\n```sh\necho "```"\nls\n```\n',
    `\n${'`'.repeat(90)}\nls\n${'`'.repeat(90)}\n`,
    `\n\`\`\`\n${'npm test\n'.repeat(30)}\`\`\`\n`
  ]
  let seed = 7
  const next = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % below
  }
  const words = (count: number) =>
    Array.from({ length: count }, () => pieces[next(pieces.length)]).join('')
  const cut = { command: 0, description: 0, question: 0 }
  for (let round = 0; round < 400; round++) {
    const command = `run ${words(next(50))}`.trim()
    const description = next(3) ? `Why: ${words(next(60))}`.trim() : ''
    const asked = `Which? ${words(next(round % 20 ? 60 : 1500))}`.trim()
    for (const source of APPS) {
      const shown = await shownIn(source, approval(command, description))
      const whole = shown.includes(command)
      const longest = Math.max(2, ...(command.match(/`+/g) ?? []).map((run) => run.length))
      const fences = source === 'slack' || source === 'lark' ? 2 * longest + 4 : 0
      // 16 is the line's own size.
      expect(whole || Buffer.byteLength(command) + fences + 16 > 1500).toBe(true)
      expect(said(shown)).toBe(whole && shown.includes(description) ? 0 : 1)
      expect(endsInCodeBlock(shown), source + JSON.stringify(shown)).toBe(false)
      cut.command += whole ? 0 : 1
      cut.description += shown.includes(description) ? 0 : 1

      const answerable = await shownIn(source, question(asked))
      // iMessage sends no question this long.
      if (answerable) {
        expect(said(answerable)).toBe(answerable.includes(asked) ? 0 : 1)
        expect(endsInCodeBlock(answerable)).toBe(false)
        cut.question += said(answerable)
      }
    }
  }
  expect(Math.min(cut.command, cut.description, cut.question)).toBeGreaterThan(20)
})
