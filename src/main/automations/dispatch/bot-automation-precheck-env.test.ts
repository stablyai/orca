import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { recordedAutomationHome } from '../../bots/access/bot-conversation-acts-for'
import { BotShareRoles } from '../../bots/team-share/bot-share-roles'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { botAutomationServiceOptions } from '../bot-automation-service-wiring'
import { runAutomationRequestPrecheck } from './automation-dispatch-request'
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
const BOT = {
  id: 'ranger',
  chatSessionId: 'owner-home',
  folderWorkspaceId: 'own-folder',
  shares: [ALICE_SHARE]
}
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
  return botAutomationPrecheckEnv(bot, target, (owner, of) => {
    const db = new OrchestrationDb(':memory:')
    try {
      if (actsFor) {
        db.botConversationActsFor.recordBotConversationActsFor('named-chat', { actsFor })
      }
      const sources = {
        parts: {
          orchestration: {
            getOrchestrationDb: () => db,
            getExistingOrchestrationDb: () => db
          },
          commands: {
            automations: {
              listRuns: () => [],
              show: () => {
                throw new Error('gone')
              }
            }
          }
        }
      }
      return recordedAutomationHome(sources, owner, of)
    } finally {
      db.close()
    }
  })?.ORCA_AGENT_SESSION_ID
}

function hostWithNamedChatIn(folderId: string | null): void {
  const conversation = folderId && { location: { workspaceId: folderWorkspaceKey(folderId) } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these two store reads are reached.
  setStructuredAgentSessionHost({
    deps: { store: { getConversation: () => conversation, listConversations: () => [] } }
  } as unknown as StructuredAgentSessionHost)
}

describe('the chat a bot automation precheck runs as', () => {
  it('is the named chat only while that chat is this bot’s', () => {
    expect(precheckSession(NAMED, { actsFor: [OWNER] })).toBeUndefined()
    hostWithNamedChatIn('own-folder')
    expect(precheckSession(NAMED)).toBe('named-chat')
    hostWithNamedChatIn('other-folder')
    expect(precheckSession(NAMED, { actsFor: [OWNER] })).toBeUndefined()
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
  it('runs no check command for a person who lost the bot, nor a Member’s', async () => {
    hostWithNamedChatIn('own-folder')
    const target = { ...NAMED, home: 'acc-alice' }
    const automation = {
      id: 'a1',
      bot: target,
      executionTargetType: 'local',
      precheck: { command: 'node -p "process.env.ORCA_AGENT_SESSION_ID"', timeoutSeconds: 20 }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these reads are reached.
    const store = {
      listAutomations: () => [automation],
      listAutomationRuns: () => [{ id: 'r1', trigger: 'scheduled' }]
    } as unknown as Store
    const resolvedWith = (share: typeof ALICE_SHARE) => {
      const target = { ok: true, bot: { ...BOT, shares: [share] }, cwd: process.cwd() }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run's target is only its bot and folder here.
      return target as unknown as AutomationRunTargetResult
    }
    const check = (access: string, share = { ...ALICE_SHARE, shareId: 'team-t1-alice' }) => {
      const roles = new BotShareRoles({
        file: () => join(tmpdir(), 'no-teams-here.json'),
        bots: () => [{ id: BOT.id, shares: [share] }],
        changed: () => {}
      })
      const shareRoles = Object.assign(roles, { accessOf: () => access, roleNow: () => access })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only whether they have the bot is read.
      const runtime = {
        parts: { bots: { records: { shareRoles } } }
      } as unknown as OrcaRuntimeService
      const options = botAutomationServiceOptions(runtime)
      return runAutomationRequestPrecheck(
        store,
        'a1',
        'r1',
        () => resolvedWith(share),
        new AbortController().signal,
        options.botPrecheckHomeOf,
        options.botPrecheckRefusal
      )
    }
    // It runs as the chat it is for, whoever's that is.
    expect((await check('full'))?.stdout).toContain('named-chat')
    expect(await check('none')).toMatchObject({
      stdout: '',
      error: 'The person this automation is for no longer has this bot.'
    })
    expect(await check('member')).toMatchObject({
      stdout: '',
      error: 'A Member’s automation may not run a check command.'
    })
    // Added while the bot was shared without levels, and a Member only since the update.
    expect((await check('member', ALICE_SHARE))?.stdout).toContain('named-chat')
    expect(await check('member', { ...ALICE_SHARE, level: 'member' })).toMatchObject({ stdout: '' })
  })
})
