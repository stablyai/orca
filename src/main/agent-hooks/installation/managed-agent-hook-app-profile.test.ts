import { expect, it, vi } from 'vitest'

vi.mock('../../app-profiles/app-profile', () => ({ isAppProfileRuntime: () => true }))

import {
  MANAGED_AGENT_HOOK_ASYNC_REMOVERS,
  MANAGED_AGENT_HOOK_INSTALLERS,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS
} from './managed-agent-hook-registry'

it('an app profile installs, refreshes and removes no hooks in the shared agent configs', () => {
  expect(MANAGED_AGENT_HOOK_INSTALLERS).toEqual([])
  expect(MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS).toEqual([])
  expect(MANAGED_AGENT_HOOK_REMOVERS).toEqual([])
  expect(MANAGED_AGENT_HOOK_ASYNC_REMOVERS).toEqual([])
})
