import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { buildAcpHandshakeLink } from '../../../acp/options/acp-resume-cursor-sync'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { findCommittedStructuredAgentSessionAdoptionReplay } from '../../conversation-adoption/structured-agent-session-history-adoption'
import {
  attachFingerprintFields,
  reserveRequestFor,
  type AgentSessionAttachParams
} from './structured-agent-session-attach'

const NOW = 1_800_000_000_000
const SESSION = 'session-adopted'
const CALLER = 'client-1'
const OPERATION = `${NOW}-${'0'.repeat(31)}1`
const CONVERSATION = 'conv-1'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-adopted-start-'))
})

afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  await rm(directory, { recursive: true, force: true })
})

function createRequest(providerHandle: AgentSessionProviderHandle) {
  const params: AgentSessionAttachParams = {
    envelope: {
      sessionId: SESSION,
      clientOperationId: OPERATION,
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'folder'
    },
    provider: 'antigravity',
    agent: 'antigravity',
    accountHome: { variable: 'HOME', path: '/home/dev' },
    runtimeKind: 'native',
    adopt: { providerHandle }
  }
  return reserveRequestFor({
    sessionId: SESSION,
    params,
    authority: {
      spawnToken: 'spawn-a',
      claimKeyId: 'key-1',
      handoffOperationId: null,
      probe: { outcome: 'indeterminate', reason: 'no answer' }
    },
    callerKey: CALLER,
    fingerprint: computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId: SESSION,
      fields: attachFingerprintFields(params)
    }),
    now: NOW
  })
}

it('records the first resume of an adopted conversation and still replays its create', async () => {
  const seed: AgentSessionProviderHandle = {
    transport: 'acp',
    agent: 'antigravity',
    nativeId: CONVERSATION
  }
  const store = await openTestAgentSessionRecordStore(directory)
  await store.reserveOwner(createRequest(seed))
  await store.commitOperationReceipt(
    store.operationOutcomeReceipt({
      callerKey: CALLER,
      operationId: OPERATION,
      outcome: { status: 'succeeded', sessionId: SESSION }
    })
  )
  const { link, resumeCursor } = buildAcpHandshakeLink({
    backend: ANTIGRAVITY_LAUNCH_SPEC.conversationBackend,
    kept: false,
    launch: {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      resume: null
    },
    started: { kind: 'resume', sessionId: CONVERSATION, response: {} },
    options: { concreteModelId: () => undefined },
    takeover: null,
    fence: 1,
    now: NOW + 1
  })
  expect(resumeCursor).toBe('{"v":1,"auth":"agy-login","mcp":[]}')

  await store.updateRecord(SESSION, { kind: 'provider-handle', args: { fence: 1, link, now: NOW } })

  await closeTestAgentSessionRecordStores()
  const reopened = await openTestAgentSessionRecordStore(directory)
  const record = reopened.getRecord(SESSION)
  expect(record?.providerHandleChain).toMatchObject([
    { origin: 'adopted', mintedAtFence: 1, handle: seed },
    { origin: 'resumed', mintedAtFence: 1, handle: { ...seed, resumeCursor } }
  ])

  const replay = findCommittedStructuredAgentSessionAdoptionReplay({
    agent: 'antigravity',
    providerSessionId: CONVERSATION,
    rowSessionId: ({ handle }) => handle.nativeId,
    selfSessionId: SESSION,
    callerKey: CALLER,
    operationId: OPERATION,
    record,
    operations: reopened.listOperationRows()
  })
  const retried = await reopened.reserveOwner(createRequest(replay!.providerHandle!))
  expect(retried.disposition).toBe('replayed')
})
