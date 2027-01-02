import { afterEach, expect, it, vi } from 'vitest'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import {
  grantAgentDefaultModelConsent,
  takeAgentDefaultModelConsent
} from '../../../../../native-chat/agent-session-wire/options/agent-default-model-consents'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentRuntimeMetadata } from '../../../../agent-session/installation/structured-agent-runtime-metadata'
import { handleStructuredAgentSessionCreate } from './structured-agent-session-create-handler'
import { structuredAgentSessionCreateIntentFingerprint } from './structured-agent-session-create-intent'

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

const SESSION = 'refused-consent-chat'
const MODEL = 'synlab/model-a'

function paramsForCreate() {
  const params = {
    envelope: {
      sessionId: SESSION,
      clientOperationId: 'op-1',
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: 'wt',
    agent: 'codex',
    options: { model: MODEL, [AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]: MODEL }
  }
  params.envelope.payloadFingerprint = structuredAgentSessionCreateIntentFingerprint(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads the create params shape used here.
    params as never
  )
  return params
}

function contextWith(overrides: {
  resolveIntent: (args: { envelope: unknown; agent: string }) => Promise<unknown>
  create: StructuredAgentSessionHost['create']
}) {
  const host = {
    create: overrides.create,
    serializeCreateIntent: (_callerKey: string, _envelope: unknown, run: () => unknown) => run(),
    deps: {
      store: {
        getOperationRow: () => null,
        getRecord: () => null,
        getConversation: () => null
      },
      agents: {
        definition: (agent: string) => structuredAgentRuntimeMetadata(agent)?.definition ?? null
      },
      logger: { warn: () => {} }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only create, serializeCreateIntent and deps before founding.
  setStructuredAgentSessionHost(host as never)
  const ctx = {
    caller: { kind: 'desktop' },
    callerScope: { kind: 'owner' },
    clientKind: undefined,
    clientCapabilities: [],
    plugin: undefined,
    runtime: {
      parts: {
        bots: { records: { list: () => [] } },
        chats: { teammateChatList: () => false },
        chatHost: {
          ensureStructuredAgentSessionHost: async () => undefined,
          resolveStructuredAgentSessionCreateIntent: overrides.resolveIntent
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only caller, scope and runtime parts used here.
  return ctx as never
}

it('withdraws a default-model agreement when the create is refused after founding', async () => {
  const params = paramsForCreate()
  let foundingCalls = 0
  const ctx = contextWith({
    resolveIntent: async ({ envelope, agent }: { envelope: unknown; agent: string }) => ({
      envelope,
      provider: agent,
      agent,
      runtimeKind: 'native',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'wt',
        workspaceKind: 'git-worktree'
      },
      accountHome: { variable: 'CODEX_HOME', path: '/host/.codex' },
      options: { model: MODEL }
    }),
    create: async (_caller, _attach, options) => {
      foundingCalls += 1
      options?.beforeFounding?.()
      expect(takeAgentDefaultModelConsent(SESSION, MODEL)).toBe(true)
      grantAgentDefaultModelConsent(SESSION, MODEL)
      return {
        ok: false,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'requestMalformed' },
          'refused'
        )
      }
    }
  })
  const result = await handleStructuredAgentSessionCreate(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads the create params shape used here.
    params as never,
    ctx
  )
  expect(result).toMatchObject({ ok: false })
  expect(foundingCalls).toBe(1)
  expect(takeAgentDefaultModelConsent(SESSION, MODEL)).toBe(false)
})

it('never grants consent when create preparation is refused before founding', async () => {
  const params = paramsForCreate()
  const create = vi.fn()
  const ctx = contextWith({
    resolveIntent: async () => {
      throw new Error('preparation refused')
    },
    create
  })
  const result = await handleStructuredAgentSessionCreate(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads the create params shape used here.
    params as never,
    ctx
  )
  expect(result).toMatchObject({ ok: false })
  expect(create).not.toHaveBeenCalled()
  expect(takeAgentDefaultModelConsent(SESSION, MODEL)).toBe(false)
})
