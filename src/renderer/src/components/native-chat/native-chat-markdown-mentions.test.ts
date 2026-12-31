// @vitest-environment happy-dom
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { BotMentionPeekRequest } from '@/components/bots/peek/bot-mention-peek-modal'
import { createNativeChatMentionExtension } from './native-chat-markdown-mentions'
import {
  NativeChatClickableBotMention,
  NativeChatClickableBotsContext,
  NativeChatPeekScopeContext
} from './NativeChatClickableBotMention'

type HastNode = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

function isHastNode(value: unknown): value is HastNode {
  return typeof value === 'object' && value !== null && 'type' in value
}

async function runMentionPipeline(
  source: string,
  plainBotNames: readonly string[]
): Promise<{ parents: string[]; plain: string }[]> {
  const ext = createNativeChatMentionExtension([], true, false, null, plainBotNames)
  const processor = unified()
    .use(remarkParse)
    .use(ext.remarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
  const tree: unknown = await processor.run(processor.parse(source), { value: source })
  const hits: { parents: string[]; plain: string }[] = []
  const walk = (node: unknown, parents: string[]): void => {
    if (!isHastNode(node)) {
      return
    }
    const plain = node.properties?.dataOrcaBotPlain
    if (typeof plain === 'string') {
      hits.push({ parents, plain })
    }
    for (const child of node.children ?? []) {
      walk(child, [...parents, node.tagName ?? node.type])
    }
  }
  walk(tree, [])
  return hits
}

function makeBot(id: string, name: string, hostId: ExecutionHostId): Bot {
  return stampBotHost(hostId, {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: 'mascot:D1',
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `session-${id}`,
    createdAt: 1,
    updatedAt: 1
  })
}

afterEach(cleanup)

describe('createNativeChatMentionExtension markdown pipeline', () => {
  it('excludes raw HTML elements, headings, code blocks, inline code, and markdown links while linkifying prose', async () => {
    const names = ['Billing Bot', 'Security Bot']

    expect(
      await runMentionPipeline('<a href="https://example.org">Billing Bot</a>', names)
    ).toEqual([])
    expect(await runMentionPipeline('<code>Billing Bot</code>', names)).toEqual([])
    expect(await runMentionPipeline('<span title="Billing Bot">Billing Bot</span>', names)).toEqual(
      []
    )
    expect(await runMentionPipeline('# Billing Bot', names)).toEqual([])
    expect(await runMentionPipeline('<h1>Billing Bot</h1>', names)).toEqual([])
    expect(await runMentionPipeline('`Billing Bot`', names)).toEqual([])
    expect(await runMentionPipeline('```\nBilling Bot\n```', names)).toEqual([])
    expect(await runMentionPipeline('[Billing Bot](https://example.org)', names)).toEqual([])

    expect(await runMentionPipeline('Billing Bot escalated this.', names)).toEqual([
      { parents: ['root', 'p'], plain: 'Billing Bot' }
    ])
    expect(
      await runMentionPipeline(
        '<a href="https://example.org">Billing Bot</a> and Security Bot escalated this.',
        names
      )
    ).toEqual([{ parents: ['root', 'p'], plain: 'Security Bot' }])
    expect(await runMentionPipeline('Check <unclosed> Billing Bot next.', names)).toEqual([
      { parents: ['root', 'p', 'unclosed'], plain: 'Billing Bot' }
    ])
  })
})

describe('NativeChatClickableBotMention nested remote peek host scoping', () => {
  it('resolves colliding IDs, remote-only IDs, and referenced chats against the peeked remote host instead of local', () => {
    const remoteHost: ExecutionHostId = 'runtime:env-build'
    const localSameId = makeBot('same-id', 'Local Bot', 'local')
    const remoteSameId = makeBot('same-id', 'Remote Bot', remoteHost)
    const remoteOnly = makeBot('remote-only', 'Security Bot', remoteHost)
    const peekedBot = makeBot('peeked-bot', 'Release Bot', remoteHost)

    const peekCalls: BotMentionPeekRequest[] = []
    const screen = render(
      createElement(
        NativeChatClickableBotsContext.Provider,
        {
          value: {
            bots: [localSameId, remoteSameId, remoteOnly, peekedBot],
            // Outer app context is local; nested peek scope must override it to remoteHost.
            activeHostId: 'local',
            onPeek: (request) => peekCalls.push(request)
          }
        },
        createElement(
          NativeChatPeekScopeContext.Provider,
          { value: { hostId: remoteHost, selfBotKey: `${remoteHost}:${peekedBot.id}` } },
          createElement(
            'div',
            null,
            createElement(NativeChatClickableBotMention, { botId: 'same-id' }, '@Remote Bot'),
            createElement(NativeChatClickableBotMention, { botId: 'remote-only' }, '@Security Bot'),
            createElement(
              NativeChatClickableBotMention,
              { botId: 'same-id', chatId: 'chat-9' },
              '@Remote Bot › chat chat-9'
            ),
            createElement(
              NativeChatClickableBotMention,
              { mentionName: 'Release Bot', plain: true },
              'Release Bot'
            )
          )
        )
      )
    )

    const remoteButtons = screen.getAllByRole('button', { name: 'Peek Remote Bot chat' })
    expect(remoteButtons).toHaveLength(2)
    fireEvent.click(remoteButtons[0])
    fireEvent.click(screen.getByRole('button', { name: 'Peek Security Bot chat' }))
    fireEvent.click(remoteButtons[1])

    expect(peekCalls).toEqual([
      { botId: 'same-id', hostId: remoteHost },
      { botId: 'remote-only', hostId: remoteHost },
      { botId: 'same-id', hostId: remoteHost, chatId: 'chat-9' }
    ])
    // Self-mention of the peeked remote bot remains non-interactive plain text.
    expect(screen.queryByRole('button', { name: 'Peek Release Bot chat' })).toBeNull()
  })
})
