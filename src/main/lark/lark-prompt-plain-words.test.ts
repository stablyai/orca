import { describe, expect, it } from 'vitest'
import { claudeApprovalItem } from '../claude/structured/journal/claude-structured-prompt-items'
import { codexApprovalItem } from '../codex/structured/prompts/codex-structured-prompt-items'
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
  it('covers long option labels listed in full under the question', async () => {
    const label = `${'Deploy the release to '.repeat(8)}![chart](x) <at id=all></at>`
    const options = [
      { id: '1', label: `${label} east` },
      { id: '2', label: `${label} west` }
    ]
    const [card] = await sentFor({ kind: 'question', promptId: 'p_3', question: 'Where?', options })
    const body = readString(card!.content, 'body', 'elements', 0, 'content')
    expect(body).toContain('chart')
    expect(body).not.toMatch(SPECIAL)
  })

  it('explains the options of a question, cut before the question or a button is', async () => {
    const post = async (east: string, west: string) => {
      const options = [
        { id: '1', label: 'us_east', description: east },
        { id: '2', label: 'us_west', description: west }
      ]
      const [card] = await sentFor({
        kind: 'question',
        promptId: 'p_4',
        question: 'Where?',
        options
      })
      expect(readString(card!.content, 'body', 'elements', 1, 'text', 'content')).toBe('us_east')
      expect(readString(card!.content, 'body', 'elements', 2, 'text', 'content')).toBe('us_west')
      return readString(card!.content, 'body', 'elements', 0, 'content')
    }
    expect(await post('Near *us*,\n<at id=all></at> ![c](https://a.test)', 'Far')).toBe(
      'Where?\n\n• us\\_east: Near \\*us\\*, @all !\\[c\\]\\(https://a.test\\)\n• us\\_west: Far'
    )
    expect(await post('word '.repeat(9_000), '"'.repeat(9_000))).toMatch(
      /^Where\?\n\n• us\\_east: (?:word )+word…\n• us\\_west: "+…$/
    )
  })
})

it('keeps the word for "approve" in every language when the tool name is long', async () => {
  const tool = '長い名前'.repeat(100)
  const [card] = await sentFor({ kind: 'approval', promptId: 'p', tool, options: [] })
  const title = (language: string) =>
    readString(card!.content, 'header', 'title', 'i18n_content', language)
  expect(title('ja_jp')).toMatch(/… を承認$/)
  expect(title('ko_kr')).toMatch(/… 승인$/)
  expect(title('de_de')).toMatch(/… genehmigen$/)
})
