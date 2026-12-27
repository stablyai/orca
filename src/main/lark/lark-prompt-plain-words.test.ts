import { describe, expect, it } from 'vitest'
import { claudeApprovalItem } from '../claude/structured/journal/claude-structured-prompt-items'
import { codexApprovalItem } from '../codex/structured/prompts/codex-structured-prompt-items'
import { cutPromptText } from '../external-conversations/cut-prompt-text'
import { formatConnectorApprovalSummary } from '../external-conversations/external-conversation-approval-summary'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { postLarkPromptCard } from './lark-prompt-delivery'
import type { LarkRestClient } from './lark-rest-client'

// Each of these tags somebody or makes Lark refuse the card when it goes out as written.
const HOSTILE = [
  '<at id=all></at>',
  '<AT ID=ou_unknown></AT>',
  '`<at id=all></at>`',
  'x ``` <at id=all></at> ```',
  '```\nopen <at id=all></at>',
  "<person id='ou_unknown'></person>",
  '![chart](not_an_image_key)'
]
const SPECIAL = /<\/?[a-z]|!\[/i
const visible = (text: string): string => text.replaceAll('\u2060', '')

function readString(value: unknown, ...path: (string | number)[]): string {
  const found = path.reduce<unknown>((at, key) => Reflect.get(Object(at), key), value)
  expect(typeof found).toBe('string')
  return String(found)
}

type Approval = Parameters<typeof formatConnectorApprovalSummary>[0]

function approval(body: Approval): ConnectorPrompt {
  const tool = body.displayName ?? body.title
  const summary = formatConnectorApprovalSummary(body, tool, { markdown: true })
  return {
    kind: 'approval',
    promptId: 'p_1',
    tool,
    summary,
    options: [{ id: 'a', label: 'Allow' }]
  }
}

function promptsHolding(words: string): ConnectorPrompt[] {
  const claude = (toolName: string, input: Record<string, unknown>, description?: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the approval item reads.
    claudeApprovalItem({ toolName, input, description } as Parameters<typeof claudeApprovalItem>[0])
  return [
    approval(
      codexApprovalItem({
        method: 'item/commandExecution/requestApproval',
        params: { command: words },
        detail: null
      })
    ),
    approval(claude('Bash', { command: 'ls' }, words)),
    approval(claude('Write', { file_path: 'notes.md', content: words })),
    { kind: 'question', promptId: 'p_2', question: words, header: words, options: [] }
  ]
}

async function sentFor(prompt: ConnectorPrompt, refuseCards = false) {
  const sent: { msgType: string; content: unknown }[] = []
  const send = async (message: { msgType: string; content: unknown }) => {
    sent.push(message)
    if (refuseCards && message.msgType === 'interactive') {
      throw new Error('refused')
    }
    return { messageId: 'om_1' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: posting a prompt only sends.
  const client = { sendMessage: send, replyMessage: send } as unknown as LarkRestClient
  const target = {
    appId: 'cli_a1b2c3d4e5f60001',
    botName: 'Scout',
    chatId: 'oc_team',
    receiveIdType: 'chat_id',
    isGroup: true
  } as const
  await postLarkPromptCard(client, target, 'ext_1', prompt, new Set())
  return sent
}

describe('what an agent or a tool wrote on a Feishu/Lark prompt', () => {
  it.each(HOSTILE)('goes out as the same visible words, never as an element: %s', async (words) => {
    for (const prompt of promptsHolding(words)) {
      const [card] = await sentFor(prompt)
      const body = readString(card!.content, 'body', 'elements', 0, 'content')
      expect(body).not.toMatch(SPECIAL)
      // A question's tags are spelled out as names, so only an approval keeps its exact words.
      if (prompt.kind === 'approval') {
        expect(visible(body)).toBe(prompt.summary)
      }

      const text = (await sentFor(prompt, true)).at(-1)!
      expect(text.msgType).toBe('text')
      const fallback = readString(text.content, 'text')
      expect(fallback).not.toMatch(SPECIAL)
      expect(visible(fallback)).toBe(
        prompt.kind === 'approval'
          ? `Approve ${prompt.tool}: please approve or deny in Orca.`
          : `${words}: please answer in Orca.`
      )
    }
  })
})

const REST = '… Open Orca for the rest.'
const said = (text: string): number => text.split(REST).length - 1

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

it('says once that a prompt is cut, exactly when some of it is missing, in no code block', () => {
  const pieces = [
    'copy folder a to b && ',
    'Größe 😀 ',
    '\n',
    '   \n',
    ' in ``` a line ',
    '\n```sh\necho "```"\nls\n```\n',
    '\n`````\n```\nls\n`````\n',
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
  let cut = 0
  for (let round = 0; round < 1500; round++) {
    const text = `Run this? ${words(next(40))}`
    const max = 30 + next(900)
    const once = cutPromptText(text, max)
    expect(Buffer.byteLength(once)).toBeLessThanOrEqual(max)
    expect(said(once)).toBe(Buffer.byteLength(text.trimEnd()) > max ? 1 : 0)
    expect(endsInCodeBlock(once)).toBe(false)
    const less = max - next(max - 29)
    const twice = cutPromptText(once, less)
    expect(Buffer.byteLength(twice)).toBeLessThanOrEqual(less)
    expect(said(twice)).toBe(said(once) || Buffer.byteLength(once.trimEnd()) > less ? 1 : 0)
    expect(endsInCodeBlock(twice)).toBe(false)

    const command = `run ${words(next(60))}`.trim()
    const description = next(2) ? `Why: ${words(next(60))}`.trim() : undefined
    for (const markdown of [true, false]) {
      const summary = formatConnectorApprovalSummary(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a summary reads.
        { toolName: 'Bash', detail: JSON.stringify({ command }), description } as Approval,
        'Bash',
        { markdown }
      )!
      expect(Buffer.byteLength(summary)).toBeLessThanOrEqual(1500)
      expect(said(summary)).toBe(summary.includes(command) ? 0 : 1)
      expect(endsInCodeBlock(summary)).toBe(false)
      cut += said(summary)
    }
  }
  expect(cut).toBeGreaterThan(100)
  // A long run of backticks in the part that is gone takes no room from the words.
  expect(cutPromptText(`Delete it?\n${'x '.repeat(900)}${'`'.repeat(1600)}`, 1500)).toHaveLength(
    1498
  )
})

it('says under a title that shows only the start of a long tool name that it is cut', async () => {
  const body = async (tool: string, summary?: string) => {
    const options = [{ id: 'a', label: 'Allow' }]
    const [card] = await sentFor({ kind: 'approval', promptId: 'p_1', tool, summary, options })
    return JSON.stringify(Reflect.get(Object(card!.content), 'body'))
  }
  const long = 'cp -r a b && '.repeat(200)
  expect(said(await body(long))).toBe(1)
  expect(said(await body(long, `ls\n${REST}`))).toBe(1)
  expect(said(await body('Bash', 'ls'))).toBe(0)
})
