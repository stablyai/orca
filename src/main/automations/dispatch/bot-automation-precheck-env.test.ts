import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationBotTarget } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { recordedAutomationHome } from '../../bots/access/bot-conversation-acts-for'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { botAutomationPrecheckEnv } from './bot-automation-precheck-env'

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

const ALICE_SHARE: NonNullable<Bot['shares']>[number] = {
  kind: 'account',
  shareId: 's1',
  accountId: 'acc-alice',
  email: 'alice@x.dev',
  addedAt: 1,
  homeSessionId: 'alice-home'
}
const BOT = { chatSessionId: 'owner-home', folderWorkspaceId: 'own-folder', shares: [ALICE_SHARE] }
const OWNER: BotRequestAsker = { kind: 'owner' }
const ALICE: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acc-alice',
  workspaceId: null,
  role: 'member'
}
const NAMED = { chat: { sessionId: 'named-chat', homeIfGone: true as const } }

function precheckSession(
  target: Pick<AutomationBotTarget, 'chat' | 'home'>,
  { bot = BOT, actsFor }: { bot?: typeof BOT; actsFor?: BotRequestAsker[] } = {}
): string | undefined {
  const db = new OrchestrationDb(':memory:')
  if (actsFor) {
    db.recordBotConversationActsFor('named-chat', { actsFor })
  }
  const sources = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => [],
    showAutomation: () => {
      throw new Error('gone')
    }
  }
  return botAutomationPrecheckEnv(bot, target, (owner, of) =>
    recordedAutomationHome(sources, owner, of)
  )?.ORCA_AGENT_SESSION_ID
}

function hostWithNamedChatIn(folderId: string | null): void {
  const conversation = folderId && { location: { workspaceId: folderWorkspaceKey(folderId) } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these two store reads are reached.
  setStructuredAgentSessionHost({
    deps: { store: { getConversation: () => conversation, listConversations: () => [] } }
  } as unknown as StructuredAgentSessionHost)
}

describe('the chat a bot automation precheck runs as', () => {
  it('is its person’s Home when it names no chat', () => {
    expect(precheckSession({})).toBe('owner-home')
    expect(precheckSession({ home: 'acc-alice' })).toBe('alice-home')
    expect(precheckSession({ home: 'acc-gone' })).toBeUndefined()
  })

  it('is the named chat only while that chat is this bot’s', () => {
    expect(precheckSession(NAMED, { actsFor: [OWNER] })).toBeUndefined()
    hostWithNamedChatIn('own-folder')
    expect(precheckSession(NAMED)).toBe('named-chat')
    hostWithNamedChatIn('other-folder')
    expect(precheckSession(NAMED, { actsFor: [OWNER] })).toBeUndefined()
  })

  it('is the Home of the person a gone chat was for, as the run’s is', () => {
    hostWithNamedChatIn(null)
    expect(precheckSession(NAMED, { actsFor: [OWNER] })).toBe('owner-home')
    expect(precheckSession(NAMED, { actsFor: [ALICE] })).toBe('alice-home')
    expect(precheckSession({ ...NAMED, home: 'acc-alice' })).toBe('alice-home')
    expect(
      precheckSession({ chat: { sessionId: 'named-chat' } }, { actsFor: [OWNER] })
    ).toBeUndefined()
  })

  it('is no one when a gone chat’s person is not on record or lost access', () => {
    hostWithNamedChatIn(null)
    expect(precheckSession(NAMED)).toBeUndefined()
    expect(precheckSession(NAMED, { actsFor: [{ kind: 'unknown' }] })).toBeUndefined()
    expect(precheckSession(NAMED, { actsFor: [OWNER, ALICE] })).toBeUndefined()
    expect(
      precheckSession(NAMED, { bot: { ...BOT, shares: [] }, actsFor: [ALICE] })
    ).toBeUndefined()
  })
})
