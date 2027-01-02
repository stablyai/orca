import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_RESTART } from '#shared/agent-session/failures/agent-session-failure-words'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  ACP_PROTOCOL_VERSION,
  type InitializeResponse
} from '../../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { setupAcpSession, type AcpSessionStartOptions } from '../../protocol/acp-session-setup'
import { AcpAgentError } from '../../transport/acp-errors'
import { initializeAcpStructuredSession } from './acp-structured-handshake'

const LISTED_MODELS = {
  currentModelId: 'gemini-4-neon-high',
  availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
}

const INITIALIZED: InitializeResponse = {
  protocolVersion: ACP_PROTOCOL_VERSION,
  agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
  authMethods: [
    { id: 'oauth-personal', name: 'Google' },
    { id: 'gemini-api-key', name: 'Gemini API key' }
  ]
}

async function runAntigravityTakeover(options: {
  cursor?: string
  adopted?: true
  lossKeys?: readonly { key: string; reason: string }[]
  request: (method: string) => Promise<unknown>
}) {
  const connection = {
    exited: false,
    closed: false,
    stderrTail: () => '',
    initialize: async () => INITIALIZED,
    requestExtension: async () => {
      throw new AcpAgentError(-32601, 'Method not found')
    },
    start: async (
      startOptions: AcpSessionStartOptions,
      accept: (started: Awaited<ReturnType<typeof setupAcpSession>>) => void
    ) =>
      setupAcpSession(
        INITIALIZED,
        startOptions,
        async (method, _params, schema, received) => {
          const parsed = schema.parse(await options.request(method))
          received?.(parsed)
          return parsed
        },
        accept
      )
  }
  const applied: ProviderTimelineEvent[] = []
  const lane = {
    dispose: () => {},
    apply: (events: readonly ProviderTimelineEvent[]) => {
      applied.push(...events)
    },
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const input = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1, permissionMode: 'own' as const },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch: {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      cwd: tmpdir(),
      env: {},
      antigravityChatAuth: { method: 'gemini-api-key' as const },
      resume: {
        sessionId: 'saved-conv-1',
        key: 'k',
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options.adopted ? { adopted: true as const } : {}),
        mayBeUnsaved: async () => false,
        lossKeys: options.lossKeys ?? []
      }
    },
    connection,
    options: new AcpStructuredOptions(),
    prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
    child: {
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      permissionModes: ANTIGRAVITY_LAUNCH_SPEC.permissionModeConfig?.values
    },
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
    onSettled: () => {},
    onSessionLost: () => {}
  }
  await initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handshake-read members are exercised here.
    input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  )
  return applied.flatMap((event) =>
    event.type === 'item.update' && event.lossWarning && event.body.kind === 'status'
      ? [{ item: event.item, text: event.body.text }]
      : []
  )
}

describe('Antigravity takeover warning rows', () => {
  it('explains cursorless model mismatch; keeps unreadable and prior rows distinct', async () => {
    const unlistedModels = {
      currentModelId: 'gemini-4-carbon',
      availableModels: LISTED_MODELS.availableModels
    }
    for (const cursor of [undefined, '']) {
      const rows = await runAntigravityTakeover({
        adopted: true,
        ...(cursor !== undefined ? { cursor } : {}),
        lossKeys: [{ key: 'older', reason: 'backend-changed' }],
        request: async (method) =>
          method === 'session/resume'
            ? { models: unlistedModels }
            : method === 'session/new'
              ? { sessionId: 'replacement-conv', models: LISTED_MODELS }
              : {}
      })
      expect(rows).toEqual([
        { item: 'session-not-restored:older', text: ANTIGRAVITY_RESTART.unknown },
        { item: 'session-not-restored:k', text: ANTIGRAVITY_RESTART.models }
      ])
    }

    const unreadable = await runAntigravityTakeover({
      adopted: true,
      cursor: '{',
      request: async (method) =>
        method === 'session/new' ? { sessionId: 'replacement-conv', models: LISTED_MODELS } : {}
    })
    expect(unreadable).toEqual([
      { item: 'session-not-restored:k', text: ANTIGRAVITY_RESTART.unreadable }
    ])
  })
})
