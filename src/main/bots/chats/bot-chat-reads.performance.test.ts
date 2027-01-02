// Guards #101570: read-only bot/connector journal reads must not open unloaded chats in host.sessions.
import { afterEach, expect, it, vi } from 'vitest'
import { AgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  standInDispatch
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { botChatJournal, botChatReads } from './bot-chat-reads'

const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const

const CHAT_RUNTIME: ChatHostRuntime = {
  parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
}

function attachClaudeParams(sessionId: string) {
  return hostTestAttachParams(null, {
    envelope: {
      sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: 'claude',
    agent: 'claude',
    providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
    accountHome: CLAUDE_HOME
  })
}

async function createAcceptedRig(sessionId: string) {
  return createQueuedMessageTestRig({
    sessionId,
    agent: 'claude',
    restartable: true,
    wrapAdapter: (scripted) => ({
      ...scripted,
      steeringMode: () => 'inject',
      dispatch: standInDispatch(async ({ sessionId: targetId, clientMessageId }) => ({
        state: 'accepted' as const,
        providerIdentity: {
          provider: 'claude' as const,
          sessionId: targetId,
          uuid: `msg-${clientMessageId}`
        }
      }))
    })
  })
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('reads unloaded bot chats without opening conversations at N and 10N', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  const io = countIo()
  try {
    await expectIoAtScale(
      async (size) => {
        const sessionIds = Array.from({ length: size }, (_, i) => `bot-read-cold-${i}`)
        const rig = await createAcceptedRig(sessionIds[0]!)
        for (const sessionId of sessionIds.slice(1)) {
          const attached = await rig.host.attach(QUEUED_RIG_CALLER, attachClaudeParams(sessionId))
          expect(attached).toMatchObject({ ok: true })
        }
        for (const [index, sessionId] of sessionIds.entries()) {
          const { id, result } = rig.send(`Remember rule ${index}`, undefined, { sessionId })
          expect(await result).toMatchObject({ ok: true })
          await rig.host.waitForSendSettlement(sessionId, id, { until: 'dispatched' })
          await eventually(() => expect(rig.host.mayHaveRunningTurn(sessionId)).toBe(false))
        }
        for (const sessionId of sessionIds) {
          await rig.host.releaseIdleSession(sessionId, true)
          expect(rig.host.hasSession(sessionId)).toBe(false)
        }
        expect(rig.host.reads.openConversationCount()).toBe(0)
        setStructuredAgentSessionHost(rig.host)
        io.spy('sql', rig.host.deps.journalDatabase, 'openSession')
        await io.settled(() => rig.host.drainStatusWrites())
        return { rig, sessionIds }
      },
      async ({ rig, sessionIds }) => {
        const reads = botChatReads(CHAT_RUNTIME)
        const journal = botChatJournal()
        for (const sessionId of sessionIds) {
          const snapshot = await reads.messagesSince(sessionId, 0)
          expect(snapshot?.items.some((item) => item.body.kind === 'message')).toBe(true)
          const latest = await journal.latestTurn(sessionId)
          expect(latest).not.toBeNull()
          const sources = await journal.sourcesAfter(sessionId, null)
          expect(sources).toEqual({ places: [], urls: [] })
          const activityAt = await rig.host.readJournal(sessionId, (r) => r.lastActivityAt())
          expect(typeof activityAt).toBe('number')
          expect(rig.host.hasSession(sessionId)).toBe(false)
        }
        expect(rig.host.reads.openConversationCount()).toBe(0)
        await io.settled()
      },
      {
        io,
        n: 2,
        ceiling: { fs: 0, rpc: 0, sql: 0 },
        cleanup: async ({ rig }) => {
          setStructuredAgentSessionHost(null)
          await rig.dispose()
        }
      }
    )
  } finally {
    io.restore()
  }
})

it('falls back only for unconverted chats and preserves missing-record errors', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  const coldId = 'read-journal-cold'
  const openId = 'read-journal-open'
  const unconvertedId = 'read-journal-unconverted'
  const rig = await createAcceptedRig(coldId)
  try {
    const attached = await rig.host.attach(QUEUED_RIG_CALLER, attachClaudeParams(openId))
    expect(attached).toMatchObject({ ok: true })
    for (const sessionId of [coldId, openId]) {
      const { id, result } = rig.send(`Seed ${sessionId}`, undefined, { sessionId })
      expect(await result).toMatchObject({ ok: true })
      await rig.host.waitForSendSettlement(sessionId, id, { until: 'dispatched' })
      await eventually(() => expect(rig.host.mayHaveRunningTurn(sessionId)).toBe(false))
      await rig.host.releaseIdleSession(sessionId, true)
      expect(rig.host.hasSession(sessionId)).toBe(false)
    }

    // Clone the released record with no journal_chat_state row to trigger conversion fallback.
    await withTestAgentSessionDatabase(rig.root, (db) => {
      const row = db
        .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
        .get(coldId)
      if (!row || typeof row.record_json !== 'string') {
        throw new Error('expected seeded record row')
      }
      const cloned = JSON.parse(row.record_json)
      cloned.sessionId = unconvertedId
      cloned.lease.sessionId = unconvertedId
      db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
        unconvertedId,
        JSON.stringify(cloned)
      )
    })
    await rig.crashRestartHostFromDisk()
    // Reopen only openId; coldId and unconvertedId stay unloaded.
    await rig.host.conversation(openId)
    expect(rig.host.hasSession(openId)).toBe(true)
    expect(rig.host.hasSession(coldId)).toBe(false)
    expect(rig.host.hasSession(unconvertedId)).toBe(false)

    const openSpy = vi.spyOn(rig.host.deps.journalDatabase, 'openSession')

    // 1. Already-open session reads directly without reopening.
    const openFingerprints = await rig.host.readJournal(openId, (r) => r.sendFingerprints())
    expect(openFingerprints.length).toBeGreaterThan(0)
    expect(openSpy).toHaveBeenCalledTimes(0)

    // 2. Non-conversion error on unloaded converted chat propagates without opening.
    await expect(
      rig.host.readJournal(coldId, () => Promise.reject(new Error('reply limit exceeded')))
    ).rejects.toThrow('reply limit exceeded')
    expect(rig.host.hasSession(coldId)).toBe(false)
    expect(openSpy).toHaveBeenCalledTimes(0)

    // 3. Missing record preserves missingRecord refusal without opening.
    let missingError: unknown
    try {
      await rig.host.readJournal('missing-session', (r) => r.sendFingerprints())
    } catch (error) {
      missingError = error
    }
    expect(missingError).toBeInstanceOf(AgentSessionRefusalError)
    if (missingError instanceof AgentSessionRefusalError) {
      expect(missingError.refusal.code).toBe('agent_session_identity_required')
    }
    expect(rig.host.hasSession('missing-session')).toBe(false)
    expect(openSpy).toHaveBeenCalledTimes(0)

    // 4. Unconverted record falls back to opening/founding once and returns the read result.
    const unconvertedFingerprints = await rig.host.readJournal(unconvertedId, (r) =>
      r.sendFingerprints()
    )
    expect(unconvertedFingerprints).toEqual([])
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(rig.host.hasSession(unconvertedId)).toBe(true)
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
