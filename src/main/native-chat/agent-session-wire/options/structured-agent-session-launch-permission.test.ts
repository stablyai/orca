import { expect, it } from 'vitest'
import { NO_STRUCTURED_AGENTS } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  structuredAgentSessionImmediatePermission,
  structuredAgentSessionLaunchPermission
} from './structured-agent-session-launch-permission'

const record = {
  sessionId: 'tidy-up-1',
  provider: 'claude' as const,
  permissionMode: 'full-access' as const
}

it('reads the ask a tool-free run launches with, not its chat’s full access (#51965)', async () => {
  const deps = { agents: NO_STRUCTURED_AGENTS, toolFreeSession: (id: string) => id === 'tidy-up-1' }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('ask')
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('ask')
})

it('keeps an ordinary chat’s full access', async () => {
  const deps = { agents: NO_STRUCTURED_AGENTS, toolFreeSession: () => false }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('full-access')
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('full-access')
})
