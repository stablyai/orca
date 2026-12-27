import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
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
  const suggestions: PermissionUpdate[] = []
  const claude = (toolName: string, input: Record<string, unknown>, description?: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the approval item reads.
    claudeApprovalItem({ toolName, input, description, suggestions } as Parameters<
      typeof claudeApprovalItem
    >[0])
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

it('shows on a Feishu/Lark card the rule Always allow saves and its file', async () => {
  const suggestions: PermissionUpdate[] = [
    {
      type: 'addRules',
      rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
      behavior: 'allow',
      destination: 'localSettings'
    }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the approval item reads.
  const item = claudeApprovalItem({ toolName: 'Bash', input: {}, suggestions } as Parameters<
    typeof claudeApprovalItem
  >[0])
  const options = item.options.map(({ id, label, description }) => ({ id, label, description }))
  const [card] = await sentFor({ kind: 'approval', promptId: 'p_1', tool: 'Bash', options })
  expect(visible(readString(card!.content, 'body', 'elements', 0, 'content'))).toContain(
    'Saves allow Bash(npm test:*) to .claude/settings.local.json'
  )
})
