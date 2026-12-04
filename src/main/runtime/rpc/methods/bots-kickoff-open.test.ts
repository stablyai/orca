import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BOT_KICKOFF_METHODS } from './bots-kickoff'

const bot = {
  id: 'bot-1',
  agent: 'codex',
  chatSessionId: 'session-1',
  folderWorkspaceId: 'home'
} as Bot

/** A host whose store already says Home's tab is visible, as after a restart that rebuilt the
 *  windowless host's snapshot without a Home row. */
function installVisibleTabHost(): void {
  const host = {
    deps: {
      store: {
        isSessionTabVisible: () => true,
        getConversation: (id: string) => ({ sessionId: id, provider: 'codex' }),
        listConversations: () => []
      }
    }
  } as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(host)
}

function openMethod() {
  const method = BOT_KICKOFF_METHODS.find((entry) => entry.name === 'bots.chat.open')
  if (!method) {
    throw new Error('bots.chat.open is missing')
  }
  return method
}

describe('bots.chat.open on a windowless host', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('republishes a Home tab the store still lists as visible', async () => {
    installVisibleTabHost()
    const publishStructuredAgentSessionTab = vi.fn(async () => {})
    const runtime = {
      bots: { assertEnabled: () => {}, list: () => [bot] },
      ensureStructuredAgentSessionHost: async () => {},
      publishStructuredAgentSessionTab
    }

    const result = await openMethod().handler({ botId: 'bot-1' } as never, { runtime } as never)

    expect(result).toEqual({ sessionId: 'session-1' })
    expect(publishStructuredAgentSessionTab).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1', agent: 'codex' })
    )
  })

  it('does not republish when the bot is gone', async () => {
    installVisibleTabHost()
    const publishStructuredAgentSessionTab = vi.fn(async () => {})
    const runtime = {
      bots: { assertEnabled: () => {}, list: () => [] },
      ensureStructuredAgentSessionHost: async () => {},
      publishStructuredAgentSessionTab
    }

    // No bot to open, so the open refuses before touching any tab.
    await expect(
      openMethod().handler({ botId: 'bot-1' } as never, { runtime } as never)
    ).rejects.toThrow('bot_not_found')
    expect(publishStructuredAgentSessionTab).not.toHaveBeenCalled()
  })
})
