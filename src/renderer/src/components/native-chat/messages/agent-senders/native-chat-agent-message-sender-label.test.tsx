// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  clearBotHostListing,
  listTwinBots,
  movedBot,
  PAIRED_HOST
} from '@/components/bots/bot-host-twins.test-fixture'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  useAgentMessageSenderBot,
  useAgentMessageSenderName
} from './native-chat-agent-message-sender-label'

const HOME = 'folder:home'
const TARGET = { kind: 'environment', environmentId: 'env-1' } as const
const WORKER = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')

const workerTab = makeUnifiedTab({
  id: 'worker-tab',
  worktreeId: HOME,
  groupId: 'group',
  entityId: WORKER,
  contentType: 'agent-session',
  executionHostId: PAIRED_HOST
})

const sender: AgentMessageSender = {
  party: { address: formatOrcaSessionAddress(WORKER), terminalHandle: null, orcaSessionId: WORKER },
  name: 'Saved Bot',
  bot: true
}

function renderSender() {
  useAppStore.setState({ unifiedTabsByWorktree: { [HOME]: [workerTab] } })
  return renderHook(() => ({
    bot: useAgentMessageSenderBot(sender, HOME, TARGET),
    name: useAgentMessageSenderName(sender, HOME, TARGET)
  })).result
}

afterEach(() => {
  cleanup()
  clearBotHostListing()
})

it("names a paired worker's sender by the bot on the paired host, not a local copy sharing its home", () => {
  listTwinBots([movedBot])
  const result = renderSender()
  expect(result.current.bot).toBe(movedBot)
  expect(result.current.name).toBe('Bot')
})

it('keeps the saved name while the paired host lists no matching bot', () => {
  listTwinBots([])
  const result = renderSender()
  expect(result.current.bot).toBeNull()
  expect(result.current.name).toBe('Saved Bot')
})
