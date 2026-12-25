// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import {
  PairedServerAskList,
  type PairedServerAskCard
} from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { publishBots } from '@/lib/bot-catalog-snapshot'

const STUDIO_MAC_INSTALL = 'install-studio-mac'
const SHARED_HOST: ExecutionHostId = toRuntimeExecutionHostId('env-shared-builder')

const rpcCalls = vi.hoisted(() =>
  vi.fn(async (_target: unknown, _method: string, _params?: unknown): Promise<unknown> => ({}))
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpcCalls }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', async (original) => ({
  ...(await original<object>()),
  sharedBotHostOf: (hostId: ExecutionHostId) =>
    hostId === SHARED_HOST ? { botName: 'Builder' } : null
}))
import { PairedServerAskCardView } from './NativeChatPairedServerAskStack'

const makeCard = (
  messageId: string,
  waitingMessageIds: string[] = [messageId]
): PairedServerAskCard =>
  PairedServerAskList.parse({
    cards: [
      {
        kind: 'server_access',
        messageId,
        waitingMessageIds,
        environmentId: 'env-dev-linux',
        serverName: 'dev-linux',
        botId: 'agent-design',
        botName: 'Design',
        botChatSessionId: 'chat-design',
        rootSession: '',
        from: { label: 'dev-linux', sender: null },
        subject: '',
        body: '',
        createdAt: '2026-12-10T18:12:00Z'
      }
    ]
  }).cards[0]

const makeBot = (overrides: Partial<Bot> = {}): Bot => ({
  id: 'agent-design',
  name: 'Design',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'design',
  folderWorkspaceId: 'fw-design',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-design',
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

describe('NativeChatPairedServerAskStack sender-chat behavior', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let liveCards: PairedServerAskCard[] = []

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    liveCards = [makeCard('msg-1')]
    rpcCalls.mockReset()
    rpcCalls.mockImplementation(async (_target, method) => {
      if (method === 'status.get') {
        return { hostDescriptor: { installationId: STUDIO_MAC_INSTALL } }
      }
      if (method === 'pairedServerAsks.servers') {
        return { servers: [] }
      }
      if (method === 'pairedServerAsks.list') {
        return { cards: liveCards }
      }
      if (method === 'pairedServerAsks.decide') {
        return { decided: true }
      }
      return {}
    })
    publishBots([makeBot()])
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (node: React.ReactNode): void => act(() => root.render(node))

  const sentByButton = (card: PairedServerAskCard): Record<string, string> => {
    const sent: Record<string, string> = {}
    let pressed = ''
    render(
      <PairedServerAskCardView
        card={card}
        botName="Design"
        submitting={undefined}
        onDecide={(decision) => void (sent[pressed] = decision)}
      />
    )
    for (const button of container.querySelectorAll('button')) {
      pressed = button.textContent
      act(() => button.click())
    }
    return sent
  }

  it('sends each answer as the decision its host expects', () => {
    expect(sentByButton(makeCard('msg-1'))).toEqual({
      'Allow once': 'once',
      'Always allow': 'allow',
      Deny: 'not_now'
    })
    expect(sentByButton({ ...makeCard('msg-1'), kind: undefined })).toEqual({
      'Allow once': 'once',
      'Always allow dev-linux': 'always',
      Deny: 'deny'
    })
    expect(container.textContent).toContain('dev-linux wants to message Design on this computer')
  })
})
