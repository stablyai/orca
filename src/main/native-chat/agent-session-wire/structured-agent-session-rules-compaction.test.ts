import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../../acp/journal/acp-structured-lane'
import { ACP_LAUNCH_SPECS } from '../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import {
  botLaunchedTurnRules,
  botRulesKey,
  withBotRulesUpdate
} from '../../bots/bot-turn-rules-update'
import {
  CAPTURED_COMPACT_SESSION_ID,
  CAPTURED_COMPACT_SUCCEEDS,
  CAPTURED_COMPACT_STOPPED_THEN_SEND
} from '../../claude/fixtures/claude-captured-compact-frames.test-fixture'
import { createClaudeJournalTranslator } from '../../claude/structured/journal/claude-structured-journal-translation'
import {
  CodexJournalCompactions,
  codexCompactionKey
} from '../../codex/structured/journal/codex-structured-journal-compactions'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  agentSessionHeldInstructionsKey,
  agentSessionInstructionsCompactionRoot,
  withOpenedAgentSessionInstructionsKey
} from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { SqlAgentSessionJournal } from '../agent-session-journal/journal-sql-store'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from './journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionCommandRun } from './providers/structured-agent-session-adapter'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'
import type { StructuredAgentSessionTurnContext } from './structured-agent-session-turn-context'

const now = 1_800_000_000_000
const scope = AGENT_JOURNAL_THREAD_SCOPE
const logger = { warn: () => {}, error: () => {} }
const oldRules = { name: 'Scout', block: 'Follow the old rules.' }
const newRules = { name: 'Scout', block: 'Follow the new rules.' }
const handles = {
  claude: claudeProviderHandle(CAPTURED_COMPACT_SESSION_ID, null),
  codex: codexProviderHandle('codex-root'),
  antigravity: { transport: 'acp', agent: 'antigravity', nativeId: 'agy-root' }
}

it.each([
  ['claude', 'success'],
  ['claude', 'exit-after-boundary'],
  ['codex', 'success'],
  ['antigravity', 'success']
] as const)(
  'refreshes a taken rules update once after a durable %s compaction (%s)',
  async (provider, compaction) => {
    const sessionId = `bot-chat-${provider}`
    const directory = await mkdtemp(join(tmpdir(), 'orca-compacted-rules-'))
    let journal: SqlAgentSessionJournal | undefined
    try {
      let store = await openTestAgentSessionRecordStore(directory)
      const location = {
        executionHostId: 'local' as const,
        wslDistro: null,
        workspaceId: 'workspace',
        workspaceKind: 'folder' as const
      }
      const accountHome = { variable: 'AGENT_HOME', path: directory }
      const handle = handles[provider]
      const launch = async (origin: 'created' | 'resumed') => {
        const reserved = await store.reserveOwner({
          sessionId,
          location,
          provider,
          accountHome,
          expectedFence: store.getRecord(sessionId)?.lease.runtimeFence ?? null,
          spawnToken: origin,
          claimKeyId: 'claim',
          handoffOperationId: null,
          probe: { outcome: 'reservation-unused' },
          operation: {
            callerKey: 'client',
            operationId: `${now}-${(origin === 'created' ? '0' : '1').repeat(32)}`,
            fingerprint: origin
          },
          now
        })
        const fence = reserved.record.lease.runtimeFence
        const link: AgentSessionProviderHandleLink = {
          handle,
          linkId: `provider-${origin}`,
          origin,
          mintedAtFence: fence,
          observedAt: now
        }
        await store.commitProcessIdentity({
          sessionId,
          fence,
          process: { hostId: 'local', pid: 4001, processStartTimeMs: now, spawnToken: origin },
          now
        })
        await store.proveOwner({ sessionId, fence, now })
        await store.updateRecord(sessionId, {
          kind: 'provider-handle',
          args: { fence, link, now },
          launched: { key: botRulesKey(origin === 'created' ? oldRules : newRules), rebuilt: false }
        })
        return fence
      }
      let fence = await launch('created')
      const open = async () =>
        SqlAgentSessionJournal.open({
          database: await openTestAgentSessionDatabase(directory),
          identity: {
            sessionId,
            workspaceId: location.workspaceId,
            hostId: 'local',
            agent: provider,
            providerHandle: handle
          }
        })
      journal = await open()
      let known = botLaunchedTurnRules({
        ...newRules,
        delivered: false,
        rebuilt: false,
        recorded: botRulesKey(oldRules)
      })
      const turnContext: StructuredAgentSessionTurnContext = {
        launchedInstructions: () => ({ key: botRulesKey(newRules), rebuilt: false }),
        plan: async (_id, _message, held) =>
          withBotRulesUpdate(known, held, null, (next) => {
            known = next
          })
      }
      turnContext.launchUpdate = (id, held) => turnContext.plan(id, body, held)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Next question' }]
      }
      const record = () => store.getRecord(sessionId) ?? null
      const launchReceipt = record()!
      const root = agentSessionInstructionsCompactionRoot(launchReceipt)!
      const claim = async (clientMessageId: string) => {
        const submission: AgentJournalSubmission = {
          clientMessageId,
          fence,
          payloadFingerprint: 'prompt',
          dispatchState: 'pending',
          submittedAt: now,
          providerItemId: null,
          reason: null,
          resolvedAt: null,
          origin: 'client'
        }
        let receipt: boolean | undefined
        const ride = structuredAgentSessionRideAlong(
          {
            sessionId,
            journal: journal!,
            record,
            turnContext,
            recordRanOptions: Object.assign(async () => {}, {
              instructions: async (given, claim) =>
                (receipt = await store.updateRecord(sessionId, {
                  kind: 'instructions-key',
                  receipt: { sessionId, fence, ...given, ...claim }
                }))
            })
          },
          submission,
          body
        )
        await ride.claim(fence, scope)
        const sent = ride
          .outgoing(body)
          .blocks.map((block) => (block.type === 'text' ? block.text : ''))
          .join('\n')
        return {
          sent,
          taken: async () => {
            await ride.taken(fence)
            return receipt
          }
        }
      }
      const feed = (answer: CompactionAnswer) => sendCompaction(journal!, fence, provider, answer)

      await feed('failure')
      expect(await journal.reads.providerCompaction(root)).toBeNull()
      const first = await claim('before-compaction')
      expect(first.sent).toContain('[Orca rules update:')
      expect(first.sent).toContain('Follow the new rules.')
      // A second claim overlaps the first accepted answer and the upcoming boundary.
      const late = await claim('stale-claim')
      expect(await first.taken()).toBe(true)
      await feed('failure')
      expect((await claim('after-failure')).sent).toBe('Next question')
      if (provider === 'codex') {
        await journal.appendItem(
          {
            provider: 'orca',
            clientMessageId: `codex-compaction:${codexCompactionKey(handle.nativeId, 'compaction')}`
          },
          { kind: 'status', text: 'Context compacted', presentation: 'compaction' },
          { fence, turnScope: scope, recovered: true }
        )
        expect(await journal.reads.providerCompaction(root)).toBeNull()
      }
      await feed(compaction)
      const boundary = await journal.reads.providerCompaction(root)
      expect(boundary).not.toBeNull()
      expect(agentSessionHeldInstructionsKey(launchReceipt, boundary)).toBe(botRulesKey(oldRules))
      expect(
        agentSessionHeldInstructionsKey(
          { ...launchReceipt, instructionsDelivery: undefined },
          boundary
        )
      ).toBeNull()
      expect(await late.taken()).toBe(false)
      await journal.close()
      await closeTestAgentSessionDatabase(directory)
      store = await openTestAgentSessionRecordStore(directory)
      await store.reconcileOnRestart({
        sessionId,
        now,
        probe: async () => ({ outcome: 'pid-absent' })
      })
      fence = await launch('resumed')
      journal = await open()
      known = botLaunchedTurnRules({
        ...newRules,
        delivered: false,
        rebuilt: false,
        recorded: botRulesKey(newRules)
      })

      const refreshed = await claim('after-restart')
      expect(refreshed.sent.match(/\[Orca rules update:/g) ?? []).toHaveLength(1)
      expect(refreshed.sent).toContain('Follow the new rules.')
      const changed: string[] = []
      store.onRecordsChanged((ids) => changed.push(...ids))
      const stamp = store.recordStamp(sessionId)
      expect(await refreshed.taken()).toBe(true)
      expect(changed).toEqual([])
      expect(store.recordStamp(sessionId)).toBe(stamp)
      if (provider !== 'antigravity') {
        await feed('repeat')
        expect(await journal.reads.providerCompaction(root)).toBe(boundary)
      }
      expect((await claim('after-refresh')).sent).toBe('Next question')

      const { kind } = record()!.instructionsDelivery!
      expect(kind).toBe('turn')
      await store.updateRecord(sessionId, {
        kind: 'release-surface',
        args: { expectedFence: fence, now }
      })
      const switched = await store.updateRecord(sessionId, {
        kind: 'commit-provider-switch',
        commit: { provider: 'cursor', accountHome, now }
      })
      expect(switched.instructionsKey).toBeUndefined()
      expect(switched.instructionsDelivery).toBeUndefined()
      expect(changed).toContain(sessionId)
      expect(store.recordStamp(sessionId)).not.toBe(stamp)
    } finally {
      try {
        await journal?.close()
      } finally {
        try {
          await closeTestAgentSessionDatabase(directory)
        } finally {
          await rm(directory, { recursive: true, force: true })
        }
      }
    }
  }
)

it('keeps the launch receipt when a provider rebuilds instructions on a resumed start', () => {
  const cursor = acpStructuredAgentDefinition(
    ACP_LAUNCH_SPECS.find((spec) => spec.agent === 'cursor')!
  )
  const link: AgentSessionProviderHandleLink = {
    handle: { transport: 'acp', agent: 'cursor', nativeId: 'resumed-chat' },
    linkId: 'resumed-cursor',
    origin: 'resumed',
    mintedAtFence: 2,
    observedAt: now
  }
  const record = agentSessionRecordFixture({
    sessionId: 'cursor-chat',
    provider: 'cursor',
    instructionsKey: botRulesKey(oldRules)
  })
  const key = botRulesKey(newRules)
  const opened = withOpenedAgentSessionInstructionsKey(
    record,
    { key, rebuilt: cursor.instructionsEachStart === true },
    link
  )
  const held = agentSessionHeldInstructionsKey(opened, '["patch-epoch",18]')
  expect(held).toBe(key)
  const known = botLaunchedTurnRules({ ...newRules, delivered: true, rebuilt: true, recorded: key })
  expect(withBotRulesUpdate(known, held, null, () => {})).toBeNull()
})

type CompactionAnswer = 'success' | 'failure' | 'repeat' | 'exit-after-boundary'

async function sendCompaction(
  journal: SqlAgentSessionJournal,
  fence: number,
  provider: keyof typeof handles,
  answer: CompactionAnswer
): Promise<void> {
  const { sessionId } = journal.identity
  const { nativeId } = handles[provider]
  const sink = createDeferredStructuredAgentSessionEventSink({ sessionId, logger })
  sink.bind({ journal, fence, publish: () => {} })
  try {
    const id = answer === 'failure' ? `failed-${journal.cursor().sequence}` : 'compaction'
    const command: StructuredAgentSessionCommandRun = {
      clientMessageId: id,
      turnId: id,
      identity: { provider: 'orca', clientMessageId: `${id}-turn` },
      resultIdentity: { provider: 'orca', clientMessageId: `${id}-result` },
      running: { kind: 'turn', turnId: id, state: 'running', startedAt: now }
    }
    if (provider === 'codex') {
      const compactions = new CodexJournalCompactions(
        sink.sink,
        () => null,
        (threadId) => ({
          turnScope: scope,
          ...(threadId === nativeId ? {} : { agentId: threadId })
        }),
        () => {}
      )
      compactions.handle(
        answer === 'repeat'
          ? {
              threadId: nativeId,
              method: 'item/completed',
              params: { turnId: id, item: { type: 'contextCompaction' } }
            }
          : {
              threadId: answer === 'failure' ? 'codex-child' : nativeId,
              method: 'thread/compacted',
              params: { turnId: id }
            }
      )
    } else if (provider === 'claude') {
      const snapshot = await journal.reads.claudeSnapshot()
      await sink.followSnapshots(({ adopt }) => {
        adopt(snapshot)
        return { adopted: Promise.resolve(), release: () => {} }
      })
      const translator = createClaudeJournalTranslator({ sink: sink.sink })
      try {
        const frames =
          answer === 'failure' ? CAPTURED_COMPACT_STOPPED_THEN_SEND : CAPTURED_COMPACT_SUCCEEDS
        const sent = frames[0]
        if ('sent' in sent) {
          if (answer !== 'repeat') {
            await journal.appendItem(command.identity, command.running, { fence, turnScope: scope })
            translator.beginCommand({
              ...command,
              providerSessionId: nativeId,
              sentUuid: sent.sent.uuid
            })
          }
          for (const event of frames.slice(1)) {
            if ('interrupt' in event) {
              translator.commandInterruptRequested(command.turnId)
            }
            if (
              'frame' in event &&
              (answer !== 'repeat' || event.frame.subtype === 'compact_boundary')
            ) {
              translator.handle({
                type: 'message',
                sessionId,
                message: { ...event.frame, session_id: nativeId },
                observedAt: now + event.at
              })
              if (answer === 'exit-after-boundary' && event.frame.subtype === 'compact_boundary') {
                translator.handle({ type: 'ended', sessionId, reason: 'exited before result' })
                break
              }
              if (event.frame.type === 'result') {
                break
              }
            }
          }
        }
        expect(await sink.drained()).toEqual({ ok: true })
      } finally {
        translator.dispose()
      }
    } else if (answer !== 'repeat') {
      const lane = new AcpStructuredLane({
        sessionId,
        sink: { ...sink.sink, tryAppendTransition: sink.sink.tryAppendTransition! },
        agent: provider,
        agentName: 'Antigravity',
        generation: 'acquisition',
        providerSessionId: nativeId,
        dialect: ANTIGRAVITY_ACP_DIALECT,
        logger,
        onInputAccepted: () => {},
        onFailed: (reason) => {
          throw new Error(reason)
        }
      })
      try {
        await journal.appendItem(command.identity, command.running, { fence, turnScope: scope })
        lane.beginCommand(command)
        lane.apply(lane.translator.openPrompt(id, now, id).events)
        lane.apply(
          lane.translator.promptResult(
            id,
            { stopReason: answer === 'failure' ? 'cancelled' : 'end_turn' },
            now + 100
          )
        )
        expect(await sink.drained()).toEqual({ ok: true })
      } finally {
        lane.dispose()
      }
    }
    expect(await sink.drained()).toEqual({ ok: true })
  } finally {
    sink.close()
  }
}
