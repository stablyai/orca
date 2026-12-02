import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { createTestParams } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { scheduleNativeChatVisualsSweep } from '../../../native-chat/conversation-files/native-chat-visuals-sweep'
import { ensureTestStructuredAgentSessionHost } from '../records/agent-session-record-store-test-harness'
import { stopStructuredAgentSessionRuntime } from './structured-agent-session-runtime'

vi.mock('../../../native-chat/conversation-files/native-chat-visuals-sweep', { spy: true })

it('keeps cold empty background chats free of provider maintenance timers', async () => {
  const intervals = vi.spyOn(globalThis, 'setInterval')
  const root = await mkdtemp(join(tmpdir(), 'orca-cold-plugin-chat-'))
  try {
    const host = await ensureTestStructuredAgentSessionHost(
      {
        stateDirectory: root,
        hostId: 'local',
        claimKeyId: 'fixture-key',
        logger: createStructuredAgentSessionLogger(),
        resolveWorkspacePath: async () => root,
        resolveCodexCommand: () => ({ command: '/fixture/codex', prefixArgs: [] }),
        resolveLaunchArgs: () => [],
        resolveClaudeAuthPolicy: () => ({ account: 'system' }),
        nativeChatVisuals: { isEnabled: () => true }
      },
      { deferMaintenanceUntilProvider: true }
    )
    const params = createTestParams()
    params.envelope.clientOperationId = createStructuredAgentSessionOperationId(randomUUID)
    const created = await host.create({ callerKey: 'plugin:fixture' }, params)
    if (!created.ok) {
      throw new Error(`empty chat creation failed: ${created.refusal.code}`)
    }
    const { sessionId } = created.value
    await host.setSessionTabVisibility(sessionId, false, undefined, { background: true })
    await host.releaseIdleSession(sessionId, true)
    expect(host.hasSession(sessionId)).toBe(false)
    expect(
      intervals.mock.calls.filter(([, delay]) => delay === 10_000 || delay === 6 * 60 * 60_000)
    ).toHaveLength(0)
    expect(scheduleNativeChatVisualsSweep).not.toHaveBeenCalled()
  } finally {
    await stopStructuredAgentSessionRuntime()
    await rm(root, { recursive: true, force: true })
    intervals.mockRestore()
  }
})
