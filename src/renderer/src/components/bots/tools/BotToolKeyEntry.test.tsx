// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotOwnTool } from '../../../../../shared/bot-tools'
import { botConnectorEntries } from '../../../../../shared/bots/connectors/bot-connector-entries'
import { BotConnectorPageShown, BotConnectorRowKey } from '../connectors/bot-connector-page'
import { BotConnectorRowFrame } from '../connectors/BotConnectorRow'
import { useBotToolKeyFix } from './BotToolKeyEntry'
import { useBotTools } from './bot-tool-checks'

const rpcCalls: { botId: string; method: string }[] = []
let listedToolsByBot: Record<string, BotOwnTool[]> = {}

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  isSameBot: (a: { hostId: string; id: string }, b: { hostId: string; id: string }) =>
    a.hostId === b.hostId && a.id === b.id,
  callBotRpc: async (bot: { id: string }, method: string) => {
    rpcCalls.push({ botId: bot.id, method })
    if (method === 'bots.tools.problems') {
      return await new Promise(() => {})
    }
    return { agent: 'claude', own: listedToolsByBot[bot.id] ?? [], inherited: [] }
  }
}))
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => [], readHostBots: () => [] }))

afterEach(() => {
  cleanup()
  rpcCalls.length = 0
  listedToolsByBot = {}
})

const KEY_MISSING_TOOL: BotOwnTool = {
  name: 'acme',
  detail: 'https://mcp.acme.example/mcp',
  remote: false,
  keyMissing: true
}

const WORKING_TOOL: BotOwnTool = {
  name: 'linear',
  detail: 'https://mcp.linear.app/mcp',
  remote: false
}

it('includes a key-missing tool in Needs you before any problems check runs', () => {
  const entries = botConnectorEntries(
    {
      slack: null,
      slackApps: undefined,
      linear: null,
      linearWorkspaces: undefined,
      members: [],
      github: null,
      google: false
    },
    {
      slack: () => ({ workspace: null, needsOwner: false, updateNeeded: false }),
      linearNeedsOwner: () => false,
      github: { installations: [], needsOwner: false },
      google: null,
      composio: { key: undefined, added: false, unread: false, connections: [] },
      tools: { own: [KEY_MISSING_TOOL, WORKING_TOOL], problems: {} },
      words: {
        webhooks: 'Webhooks',
        viaComposio: 'via Composio',
        composioApps: 'Composio apps',
        titleSeparator: ' · '
      }
    }
  )
  const byKey = new Map(entries.map((entry) => [entry.key, entry.needsOwner]))
  expect(byKey.get('app:acme')).toBe(true)
  expect(byKey.get('app:linear')).toBe(false)
})

it('skips the problems check and never marks a key-missing tool unconfirmed while another checks', async () => {
  listedToolsByBot = {
    'bot-only-key-missing': [KEY_MISSING_TOOL],
    'bot-mixed': [KEY_MISSING_TOOL, WORKING_TOOL]
  }

  const onlyKeyMissing = renderHook(() =>
    useBotTools({ hostId: 'local', id: 'bot-only-key-missing' }, 'apps')
  )
  await waitFor(() => expect(onlyKeyMissing.result.current.view.status).toBe('ready'))
  expect(
    rpcCalls.filter((call) => call.botId === 'bot-only-key-missing').map((call) => call.method)
  ).toEqual(['bots.tools.list'])
  expect(onlyKeyMissing.result.current.view).toMatchObject({ status: 'ready', problems: {} })

  const mixed = renderHook(() => useBotTools({ hostId: 'local', id: 'bot-mixed' }, 'apps'))
  await waitFor(() => expect(mixed.result.current.view.status).toBe('ready'))
  expect(mixed.result.current.view).toMatchObject({
    status: 'ready',
    problems: { linear: { kind: 'unconfirmed' } }
  })
  if (mixed.result.current.view.status === 'ready') {
    expect(mixed.result.current.view.problems.acme).toBeUndefined()
  }
})

it('keeps the attention dot and Enter key label on the Connectors list after back-navigation while entering', () => {
  function Row({ page }: { page: string | null }) {
    const keyFix = useBotToolKeyFix(KEY_MISSING_TOOL, false)
    return (
      <BotConnectorPageShown.Provider value={page}>
        <BotConnectorRowKey.Provider value="local:bot-1\u0000app:acme">
          <BotConnectorRowFrame
            icon={null}
            name="Acme"
            description={keyFix?.line ?? ''}
            status={null}
            fix={keyFix?.fix ?? null}
          >
            {keyFix?.entering ? <div data-testid="key-form">form</div> : null}
          </BotConnectorRowFrame>
        </BotConnectorRowKey.Provider>
      </BotConnectorPageShown.Provider>
    )
  }

  const view = render(<Row page="local:bot-1\u0000app:acme" />)
  const enterButton = screen.getByRole('button', { name: 'Enter key' })
  act(() => {
    fireEvent.click(enterButton)
  })
  expect(screen.getByTestId('key-form')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Enter key' })).toBeNull()

  // Navigating back to the Connectors list keeps the yellow attention dot and "Enter key" line.
  view.rerender(<Row page={null} />)
  expect(screen.getByText('Enter key')).toBeTruthy()
  expect(view.container.querySelector('.bg-status-warning')).toBeTruthy()
})
