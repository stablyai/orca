import { expect, it } from 'vitest'
import { NO_STRUCTURED_AGENTS } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  structuredAgentSessionImmediatePermission,
  structuredAgentSessionLaunchPermission
} from './structured-agent-session-launch-permission'

// A bot's look ('look-1') and its tidy-up ('tidy-up-1') are its read-only runs.
const deps = {
  agents: NO_STRUCTURED_AGENTS,
  isReadOnlySession: (id: string) => id === 'look-1' || id === 'tidy-up-1'
}

it('reads the ask a tool-free run launches with, not its chat’s full access (#51965)', async () => {
  const record = { sessionId: 'tidy-up-1', provider: 'claude', permissionMode: 'full-access' }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('ask')
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('ask')
})

it.each(['auto', 'full-access', 'own'] as const)(
  'runs a Codex look-around’s turns asking, not its bot’s %s, so Orca’s allow-list answers its approvals',
  async (permissionMode) => {
    const record = { sessionId: 'look-1', provider: 'codex', permissionMode }
    await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('ask')
    expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('ask')
  }
)

it.each([
  ['claude', 'dont-ask'],
  ['claude', 'full-access'],
  ['codex', 'auto'],
  ['codex', 'full-access']
] as const)('keeps an ordinary %s chat’s %s', async (provider, permissionMode) => {
  const record = { sessionId: 'chat-1', provider, permissionMode }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe(permissionMode)
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe(permissionMode)
})

it("runs a non-Claude chat configured with Don't ask as Ask, never as an unsupported mode", async () => {
  const record = { sessionId: 'chat-1', provider: 'codex', permissionMode: 'dont-ask' }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('ask')
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('ask')
})
