import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { BotGroupStore } from '../../../../../bots/groups/bot-group-store'
import { BotGroupDb } from '../../../../orchestration/db/bot-groups/bot-group-store-db'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import SyncDatabase from '../../../../../sqlite/sync-database'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { setAgentSessionRecordUserName } from '../../../../agent-session/records/agent-session-record-conversation-name'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { STRUCTURED_AGENT_SESSION_RENAME_METHODS } from './structured-agent-session-rename'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_MOBILE_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

const ACTIVE_GROUP_SESSION = 'bot-group-member-active'
const RETIRED_GROUP_SESSION = 'bot-group-member-retired'

const PAIRED_CLI = {
  clientKind: 'runtime' as const,
  clientCapabilities: [AGENT_LAUNCH_RUNTIME_CAPABILITY, AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY]
}

const MOBILE_SPOOFING_RENAME_ONLY = {
  clientKind: 'mobile' as const,
  clientCapabilities: [AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY]
}

const CAPABILITY_MISSING = {
  ok: false,
  error: {
    message: 'structured_agent_session_unsupported',
    data: {
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'clientCapabilityMissing' }
      }
    }
  }
}

let db: SyncDatabase
let install: ReturnType<typeof vi.fn>

function rename(sessionId: string, client?: Parameters<typeof call>[2], name = 'Renamed chat') {
  return call(
    'agentSession.rename',
    { sessionId, name },
    client,
    {
      parts: {
        orchestration: { getOrchestrationDb: () => ({ db, botGroups: new BotGroupDb(db) }) },
        chatHost: { ensureStructuredAgentSessionHost: install }
      }
    },
    STRUCTURED_AGENT_SESSION_RENAME_METHODS
  )
}

function installHost(sessionAgent: (sessionId: string) => string | null = () => 'codex'): void {
  const host = hostStub()
  Object.assign(host.reads, { sessionAgent: vi.fn(sessionAgent) })
  setStructuredAgentSessionHost(host)
}

// A profile with a group room loads the bot subsystems before its runtime.
beforeAll(() => loadBotSubsystems())

beforeEach(() => {
  db = new SyncDatabase(':memory:')
  const store = new BotGroupStore(db)
  store.put({
    id: 'group-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-1', sessionId: ACTIVE_GROUP_SESSION }],
    formerSessionIds: [RETIRED_GROUP_SESSION],
    replyMode: { kind: 'all' }
  })
  install = vi.fn(async () => {
    installHost()
  })
  installHost()
})

afterEach(() => {
  clearStructuredHostStub()
  db.close()
})

describe('agentSession.rename access and capability gates', () => {
  it('blocks paired mobile from using the CLI rename-only capability bypass', async () => {
    const retired = await rename(RETIRED_GROUP_SESSION, MOBILE_SPOOFING_RENAME_ONLY)
    expect(retired).toMatchObject({
      ok: false,
      error: { message: 'This bot is no longer a member of the group.' }
    })

    const regular = await rename(SESSION, MOBILE_SPOOFING_RENAME_ONLY)
    expect(regular).toMatchObject(CAPABILITY_MISSING)

    expect(
      getStructuredAgentSessionHost()?.mutations.setUserConversationName
    ).not.toHaveBeenCalled()

    clearStructuredHostStub()
    await expect(rename(SESSION, MOBILE_SPOOFING_RENAME_ONLY)).resolves.toMatchObject(
      CAPABILITY_MISSING
    )
    expect(install).not.toHaveBeenCalled()
  })

  it('enforces bot-group membership on the paired CLI rename-only path without installing cold hosts', async () => {
    await expect(rename(RETIRED_GROUP_SESSION, PAIRED_CLI)).resolves.toMatchObject({
      ok: false,
      error: { message: 'This bot is no longer a member of the group.' }
    })
    expect(
      getStructuredAgentSessionHost()?.mutations.setUserConversationName
    ).not.toHaveBeenCalled()

    clearStructuredHostStub()
    await expect(rename(RETIRED_GROUP_SESSION, PAIRED_CLI)).resolves.toMatchObject({
      ok: false,
      error: { message: 'This bot is no longer a member of the group.' }
    })
    expect(install).not.toHaveBeenCalled()
  })

  it('guards conditional rename retries against overwriting a newer user rename while allowing auto-naming and idempotent confirmation', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setAgentSessionRecordUserName only reads/updates sessionId, conversationName, conversationNameSource, and updatedAt.
    const baseRecord = {
      sessionId: SESSION,
      conversationName: 'Auto title',
      updatedAt: 100
    } as AgentSessionRecord

    // Automatic naming or regeneration before confirm must not block the user's phone rename.
    expect(
      setAgentSessionRecordUserName(baseRecord, 'Phone title', 'rename', 200, {
        expectedName: null,
        expectedNameSource: null
      })
    ).toMatchObject({ applied: true, record: { conversationName: 'Phone title' } })
    expect(
      setAgentSessionRecordUserName(
        { ...baseRecord, conversationName: 'Regenerated title' },
        'Phone title',
        'rename',
        200,
        { expectedName: 'Auto title', expectedNameSource: null }
      )
    ).toMatchObject({ applied: true, record: { conversationName: 'Phone title' } })

    // Intervening desktop rename wins over a stale lost-reply phone confirm.
    const afterDesktop = setAgentSessionRecordUserName(baseRecord, 'Desktop title', 'rename', 200)
    expect(afterDesktop.applied).toBe(true)
    const staleConfirm = setAgentSessionRecordUserName(
      afterDesktop.record,
      'Phone title',
      'rename',
      300,
      { expectedName: 'Auto title', expectedNameSource: null }
    )
    expect(staleConfirm.applied).toBe(false)
    expect(staleConfirm.record.conversationName).toBe('Desktop title')

    // Even renaming back to the original auto-generated text is protected by expectedNameSource.
    const renamedBack = setAgentSessionRecordUserName(
      afterDesktop.record,
      'Auto title',
      'rename',
      350
    )
    const staleAfterSameText = setAgentSessionRecordUserName(
      renamedBack.record,
      'Phone title',
      'rename',
      400,
      { expectedName: 'Auto title', expectedNameSource: null }
    )
    expect(staleAfterSameText.applied).toBe(false)
    expect(staleAfterSameText.record.conversationName).toBe('Auto title')

    // An already-landed phone rename confirms idempotently, and an unchanged baseline still applies.
    const afterPhone = setAgentSessionRecordUserName(baseRecord, 'Phone title', 'rename', 250)
    expect(
      setAgentSessionRecordUserName(afterPhone.record, 'Phone title', 'rename', 300, {
        expectedName: 'Auto title',
        expectedNameSource: null
      })
    ).toMatchObject({ applied: true, record: { conversationName: 'Phone title' } })

    // End-to-end RPC handler applies expectedName/expectedNameSource against real record state.
    let stored = afterDesktop.record
    const host = hostStub()
    Object.assign(host.reads, { sessionAgent: vi.fn(() => 'codex') })
    Object.assign(host.mutations, {
      setUserConversationName: async (
        _id: string,
        name: string,
        write: 'rename' | 'legacy-alias' | 'release',
        _onApplied?: unknown,
        expectation?: { expectedName?: string | null; expectedNameSource?: 'user' | null }
      ) => {
        const result = setAgentSessionRecordUserName(stored, name, write, 500, expectation)
        stored = result.record
        return { name: stored.conversationName ?? null, applied: result.applied }
      }
    })
    setStructuredAgentSessionHost(host)
    const reply = await call(
      'agentSession.rename',
      {
        sessionId: SESSION,
        name: 'Phone title',
        expectedName: 'Auto title',
        expectedNameSource: null
      },
      STRUCTURED_MOBILE_CLIENT,
      {
        parts: {
          orchestration: { getOrchestrationDb: () => ({ db, botGroups: new BotGroupDb(db) }) },
          chatHost: { ensureStructuredAgentSessionHost: install }
        }
      },
      STRUCTURED_AGENT_SESSION_RENAME_METHODS
    )
    expect(reply).toMatchObject({ ok: true, result: { name: 'Desktop title', applied: false } })
    expect(stored.conversationName).toBe('Desktop title')
  })
})
