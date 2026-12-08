import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { computeAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { noteAcpForkVersion } from '../../../../acp/capabilities/acp-fork-support'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { AcpRpcError } from '../../../../acp/transport/acp-errors'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { attachFingerprintFields } from '../../acquisition/structured-agent-session-attach'
import { prepareStructuredAgentSessionFork } from '../../acquisition/structured-agent-session-fork'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  acceptedDispatch,
  createRestTestRig,
  REST_TEST_CALLER,
  type RestTestRig
} from './structured-agent-session-rest-test-rig.test-fixture'

const PARENT_SESSION = 'chat-agy-parent'
const PARENT_CONV = '11111111-6007-4ca0-8b42-e3223c31ac7b'
const CHILD_CONV = '22222222-6007-4ca0-8b42-e3223c31ac7b'
const ABANDONED_CONV = '33333333-6007-4ca0-8b42-e3223c31ac7b'
const CURSOR = '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium","mcp":[]}'

let rig: RestTestRig | null = null

afterEach(async () => {
  noteAcpForkVersion('antigravity', null)
  await rig?.dispose()
  rig = null
})

async function setupSeededAntigravityParent(
  copyConversation: NonNullable<StructuredAgentSessionAdapter['copyConversation']>
) {
  let activeRig: RestTestRig | null = null
  const baseDef = acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
  const definition = {
    ...baseDef,
    capabilities: { ...baseDef.capabilities, compact: false }
  }
  const adapter: StructuredAgentSessionAdapter = {
    open: async () => ({ reportedOptions: {} }),
    acquire: async ({ fence, spawnToken }) => ({
      acquisitionGeneration: `gen-${fence}`,
      process: { hostId: 'local', pid: 4242, processStartTimeMs: 1_700_000_000_000, spawnToken },
      link: {
        linkId: `link-${fence}`,
        handle: {
          transport: 'acp',
          agent: 'antigravity',
          nativeId: PARENT_CONV,
          resumeCursor: CURSOR
        },
        origin: 'created',
        mintedAtFence: fence,
        observedAt: 1_700_000_000_000
      }
    }),
    closeSession: async () => true,
    releaseAcquisition: async () => true,
    dispatch: async () => acceptedDispatch(),
    cancelTurn: async () => ({ cancelled: true }),
    answerPrompt: async ({ commit }) => commit(),
    setOption: async () => undefined,
    copyConversation
  }
  activeRig = await createRestTestRig({
    agents: new StructuredAgentRegistry([{ definition, adapter }]),
    adapter,
    resolveWorkspacePath: async () => activeRig!.root
  })
  rig = activeRig

  const geminiDir = join(activeRig.root, '.gemini')
  const logsDir = join(
    geminiDir,
    'antigravity-cli',
    'brain',
    PARENT_CONV,
    '.system_generated',
    'logs'
  )
  await mkdir(logsDir, { recursive: true })
  const transcriptPath = join(logsDir, 'transcript_full.jsonl')
  await writeFile(
    transcriptPath,
    `${[
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        content: '<USER_REQUEST>\nHello\n</USER_REQUEST>'
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: 'Hi there'
      })
    ].join('\n')}\n`
  )

  const accountHome = { variable: 'GEMINI_HOME' as const, path: geminiDir }
  const parentParams = hostTestAttachParams(null, {
    envelope: {
      sessionId: PARENT_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: 'antigravity',
    agent: 'antigravity',
    accountHome,
    providerHandle: undefined,
    adopt: {
      providerHandle: {
        transport: 'acp',
        agent: 'antigravity',
        nativeId: PARENT_CONV,
        resumeCursor: CURSOR
      },
      transcriptPath
    }
  })
  const createdParent = await activeRig.host.create(REST_TEST_CALLER, parentParams)
  if (!createdParent.ok) {
    throw new Error(`parent create failed: ${createdParent.refusal.code}`)
  }
  const answerIdentity = {
    provider: 'legacy' as const,
    agent: 'antigravity',
    sessionId: PARENT_CONV,
    recordId: 'step:1'
  }
  return { activeRig, throughItemId: agentJournalItemKey(answerIdentity) }
}

function childEnvelope(sessionId: string) {
  return {
    sessionId,
    clientOperationId: hostTestOperationId(),
    expectedRuntimeFence: null,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method: 'agentSession.create',
      sessionId,
      fields: { worktree: `id:${HOST_TEST_LOCATION.workspaceId}`, agent: 'antigravity' }
    })
  }
}

describe('Antigravity native fork staging, discard, and cold portable fallback', () => {
  it('retains the native copy across journal staging on commit and discards only uncommitted forks', async () => {
    let discardCalls = 0
    let copyCount = 0
    const { activeRig, throughItemId } = await setupSeededAntigravityParent(async () => ({
      sessionId: ++copyCount === 1 ? CHILD_CONV : ABANDONED_CONV,
      resumeCursor: CURSOR,
      discard: async () => {
        discardCalls += 1
      }
    }))

    const committedParams = await prepareStructuredAgentSessionFork({
      host: activeRig.host,
      sessionId: PARENT_SESSION,
      throughItemId,
      agent: 'antigravity',
      location: HOST_TEST_LOCATION,
      envelope: childEnvelope('chat-agy-child-committed')
    })
    const created = await activeRig.host.create(REST_TEST_CALLER, {
      ...committedParams,
      envelope: {
        ...committedParams.envelope,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.attach',
          sessionId: 'chat-agy-child-committed',
          fields: attachFingerprintFields(committedParams)
        })
      }
    })
    expect(created.ok).toBe(true)
    expect(discardCalls).toBe(0)
    expect(
      activeRig.store.getRecord('chat-agy-child-committed')?.providerHandleChain.at(-1)?.handle
    ).toEqual({
      transport: 'acp',
      agent: 'antigravity',
      nativeId: CHILD_CONV,
      resumeCursor: CURSOR
    })

    const abandonedParams = await prepareStructuredAgentSessionFork({
      host: activeRig.host,
      sessionId: PARENT_SESSION,
      throughItemId,
      agent: 'antigravity',
      location: HOST_TEST_LOCATION,
      envelope: childEnvelope('chat-agy-child-abandoned')
    })
    await abandonedParams.fork?.prepared.close()
    expect(discardCalls).toBe(0)
    await abandonedParams.fork?.discardUncommitted?.()
    await abandonedParams.fork?.discardUncommitted?.()
    expect(discardCalls).toBe(1)
  })

  it('switches explicitly to portable fork in one retry when a versionless CLI rejects session/fork with -32601', async () => {
    let copyCalls = 0
    const { activeRig, throughItemId } = await setupSeededAntigravityParent(async () => {
      copyCalls += 1
      throw new Error('Antigravity could not copy this chat.', {
        cause: new AcpRpcError(-32601, 'session/fork is not advertised')
      })
    })

    const params = await prepareStructuredAgentSessionFork({
      host: activeRig.host,
      sessionId: PARENT_SESSION,
      throughItemId,
      agent: 'antigravity',
      location: HOST_TEST_LOCATION,
      envelope: childEnvelope('chat-agy-child-portable')
    })

    expect(copyCalls).toBe(1)
    expect(params.adopt).toBeUndefined()
    expect(params.fork?.conversationName).toBe('Antigravity Chat')
  })
})
