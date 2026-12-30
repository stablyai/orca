import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect } from 'vitest'
import { activeProviderContext } from '../../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { computeAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuePause } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionExecutionLocation } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  openTestAgentSessionRecordStore,
  openTestAgentSessionDatabase
} from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionRecoveryCapsule } from '../../../../runtime/agent-session/records/recovery/agent-session-recovery-capsule'
import { StructuredAgentSessionHost } from '../structured-agent-session-host'

import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as DEFAULT_SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId,
  resetHostTestOperationIds
} from './structured-agent-session-host-test-data.test-fixture'
import { closeTestJournalHostDatabase } from '../../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { seedQueuedRigLegacyJournal } from './structured-agent-session-queued-legacy-journal.test-fixture'
import { createStructuredAgentSessionLogger } from '../structured-agent-session-logger'
import {
  createQueuedRigProvider,
  eventually,
  rigMessage,
  type RigSendOptions,
  type QueuedRigProviderOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'

export const QUEUED_RIG_CALLER = { callerKey: 'client-1' }
export type QueuedMessageTestRig = Awaited<ReturnType<typeof createQueuedMessageTestRig>>

export async function createQueuedMessageTestRig(
  options: QueuedRigProviderOptions & {
    sessionId?: string
    legacyInputs?: true
    idleSweep?: StructuredAgentSessionHostDeps['idleSweep']
    now?: () => number
    /** Teardown records its restart offers, which `restartOffers` lists. */
    recoveryCapsule?: true
    location?: AgentSessionExecutionLocation
    /** Defaults to indeterminate. */
    probeOwner?: StructuredAgentSessionHostDeps['probeOwner']
    onRequestFailure?: StructuredAgentSessionHostDeps['onRequestFailure']
    usageLimitAutoContinue?: StructuredAgentSessionHostDeps['usageLimitAutoContinue']
    /** Other host hooks a case sets, such as its turn context or queued-message gates. */
    hostDeps?: Partial<StructuredAgentSessionHostDeps>
    beforeAttach?: (host: StructuredAgentSessionHost, root: string) => void
    attach?: Parameters<typeof hostTestAttachParams>[1]
  } = {}
) {
  const SESSION = options.sessionId ?? DEFAULT_SESSION
  const root = await mkdtemp(join(tmpdir(), 'orca-queued-messages-'))
  resetHostTestOperationIds()
  let store = await openTestAgentSessionRecordStore(root, options)
  const provider = createQueuedRigProvider(
    () => store,
    options,
    () => host
  )
  let journalDatabase = await openTestAgentSessionDatabase(root)
  const makeHost = () =>
    new StructuredAgentSessionHost({
      agents: claudeAndCodexDeclared(),
      checkpointFolder: (_location, folder) => folder,
      logger: createStructuredAgentSessionLogger(),
      store,
      adapter: provider.adapter,
      journalDatabase,
      claimKeyId: 'key-1',
      mintSpawnToken: () => 'spawn-1',
      now: options.now ?? (() => NOW),
      onRequestFailure: options.onRequestFailure,
      usageLimitAutoContinue: options.usageLimitAutoContinue,
      ...(options.probeOwner ? { probeOwner: options.probeOwner } : {}),
      ...(options.idleSweep ? { idleSweep: options.idleSweep } : {}),
      ...options.hostDeps,
      ...(options.recoveryCapsule ? { recoveryCapsule: new AgentSessionRecoveryCapsule(root) } : {})
    })
  let host = makeHost()
  options.beforeAttach?.(host, root)
  const firstAttach = hostTestAttachParams(null, {
    ...(options.location ? { location: options.location } : {}),
    envelope: {
      sessionId: SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    ...(options.agent === 'claude'
      ? ({
          provider: 'claude',
          agent: 'claude',
          providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null },
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
        } as const)
      : {}),
    ...options.attach
  })
  const pinLegacy = options.legacyInputs && seedQueuedRigLegacyJournal(root, SESSION, options.agent)
  expect(await host.attach(QUEUED_RIG_CALLER, firstAttach)).toMatchObject({ ok: true })
  pinLegacy?.(host)

  function envelope(
    fields: Record<string, unknown>,
    method: string,
    clientOperationId: string,
    sessionId = SESSION
  ) {
    return {
      sessionId,
      clientOperationId,
      expectedRuntimeFence: 1,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({ method, sessionId, fields })
    }
  }

  /** Match client RPC sends; internal marks host-origin mail/continuations, from identifies the agent. */
  function send(text: string, delivery?: 'queue-if-active', options?: RigSendOptions) {
    const body = rigMessage(text, options)
    const clientOperationId = hostTestOperationId()
    // Sender identity is excluded from the payload fingerprint.
    const fields = {
      body: agentSessionMessagePayload(body),
      ...(delivery ? { delivery } : {}),
      ...(options?.carried ? { options: options.carried } : {}),
      ...(options?.optionsAgent ? { optionsAgent: options.optionsAgent } : {}),
      ...(options?.targetSelection ? { targetSelection: options.targetSelection } : {})
    }
    const sent = envelope(fields, 'agentSession.send', clientOperationId, options?.sessionId)
    const result = host.send(QUEUED_RIG_CALLER, {
      envelope: { ...sent, expectedRuntimeFence: options?.fence ?? 1 },
      ...fields,
      body,
      ...(options?.internal ? {} : { userSend: true as const }),
      ...(options?.personsMessage ? { personsMessage: true as const } : {})
    })
    return { id: clientOperationId, result }
  }

  function stop(clientOperationId = hostTestOperationId(), caller = QUEUED_RIG_CALLER) {
    return host.mutations.cancel(caller, {
      envelope: envelope({}, 'agentSession.cancel', clientOperationId)
    })
  }

  function sendNow(
    messageId: string,
    clientOperationId = hostTestOperationId(),
    sessionId = SESSION
  ) {
    return host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
      envelope: envelope(
        { messageId },
        'agentSession.queuedMessageSend',
        clientOperationId,
        sessionId
      ),
      messageId
    })
  }

  function deleteQueued(messageId: string, clientOperationId = hostTestOperationId()) {
    const sent = envelope({ messageId }, 'agentSession.queuedMessageDelete', clientOperationId)
    return host.queued.queuedMessageDelete(QUEUED_RIG_CALLER, { envelope: sent, messageId })
  }

  /** The open session's journal, which a case seeds rows into as the provider would. */
  const journal = (id = SESSION) => host.collaboratorsForTests().sessions.get(id)!.journal

  /** Reads again, as a client does, when live work kept moving during the read. */
  async function readTail(sessionId: string) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await host.history({ sessionId, direction: 'tail' })
      } catch (error) {
        const moving =
          error instanceof AgentSessionRefusalError &&
          error.refusal.code === 'agent_session_journal_unreadable'
        if (!moving || attempt === 100) {
          throw error
        }
        await delay(10)
      }
    }
  }

  async function submission(id: string, sessionId = SESSION) {
    await readTail(sessionId)
    return journal(sessionId).reads.submission(id)
  }

  async function handoff(draftId: string): Promise<AgentJournalSubmission | undefined> {
    await readTail(SESSION)
    return (await journal().reads.input({ kind: 'linked-to', messageId: draftId })).submissions.at(
      -1
    )
  }

  /** Handoff submission IDs differ from their draft IDs. */
  async function handoffId(draftId: string): Promise<string> {
    const sent = await handoff(draftId)
    if (!sent) {
      throw new Error(`draft ${draftId} has not been handed off`)
    }
    return sent.clientMessageId
  }

  async function drafts(
    sessionId = SESSION
  ): Promise<{ messageId: string; state: string; paused?: true }[]> {
    const page = await readTail(sessionId)
    if (!page.ok) {
      throw new Error('history refused')
    }
    return (page.page.queuedMessages ?? []).map(({ messageId, state, paused }) => ({
      messageId,
      state,
      ...(paused ? { paused } : {})
    }))
  }

  /** Wait for startup proof and provider dispatch before the first send can hold work. */
  async function workingSend(options?: RigSendOptions): Promise<string> {
    const sessionId = options?.sessionId ?? SESSION
    const { id, result } = send('work on this', undefined, options)
    await result
    await eventually(async () => {
      if (host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase === 'starting') {
        provider.proveOpen()
      }
      expect(provider.dispatch.mock.calls.some(([c]) => c.clientMessageId === id)).toBe(true)
    })
    return id
  }

  async function settleAccepted(id: string, itemId: string): Promise<void> {
    await host.mutations.settleLateDispatch({
      sessionId: SESSION,
      clientMessageId: id,
      providerIdentity: {
        provider: 'codex',
        threadId: activeProviderContext(store.getRecord(SESSION)!).head?.handle.nativeId ?? THREAD,
        turnId: `turn-${itemId}`,
        ordinal: 0
      }
    })
  }

  async function settleRejected(id: string, providerText: string): Promise<void> {
    const detail = { text: providerText, audience: 'person' as const }
    await host.mutations.settleLateDispatch({
      sessionId: SESSION,
      clientMessageId: id,
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('providerRejected', { detail }), {
        surface: 'rejection'
      })
    })
  }

  /** Replace the host without graceful close, reusing persisted state. */
  function crashRestartHostProcess(): void {
    host = makeHost()
  }

  /** A crash also closes the database, so the dead host's unfinished work can't write under the next. */
  async function crashRestartHostFromDisk(): Promise<void> {
    await host.collaboratorsForTests().runtimeState.stopLeaseRenewal()
    await closeTestJournalHostDatabase(root)
    journalDatabase = await openTestAgentSessionDatabase(root)
    store = await openTestAgentSessionRecordStore(root, options)
    crashRestartHostProcess()
  }

  const quitRestartHostProcess = (): Promise<void> =>
    host.flushAllStreamedEvents().then(crashRestartHostProcess)

  async function queuePause(sessionId = SESSION): Promise<AgentSessionQueuePause | null> {
    const page = await readTail(sessionId)
    if (!page.ok) {
      throw new Error('history refused')
    }
    return page.page.queuePause ?? null
  }

  function resume(clientOperationId = hostTestOperationId()) {
    return host.queued.queuedMessagesResume(QUEUED_RIG_CALLER, {
      envelope: envelope({}, 'agentSession.queuedMessagesResume', clientOperationId)
    })
  }

  async function proveStart(): Promise<void> {
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('starting')
    )
    provider.proveOpen()
    await Promise.resolve()
  }

  async function dispose(): Promise<void> {
    await host.flushAllStreamedEvents()
    await closeTestJournalHostDatabase(root)
    await rm(root, { recursive: true, force: true })
  }

  return {
    root,
    get store() {
      return store
    },
    get host() {
      return host
    },
    ...provider,
    envelope,
    send,
    stop,
    sendNow,
    deleteQueued,
    journal,
    submission,
    handoff,
    handoffId,
    drafts,
    workingSend,
    settleAccepted,
    settleRejected,
    restartHostProcess: quitRestartHostProcess,
    crashRestartHostProcess,
    crashRestartHostFromDisk,
    quitRestartHostProcess,
    queuePause,
    restartOffers: async () =>
      (await host.restartResume.list()).map(({ sessionId, work }) => ({ sessionId, work })),
    resume,
    proveStart,
    dispose
  }
}
