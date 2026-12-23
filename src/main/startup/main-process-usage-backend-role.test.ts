// @orca-isolated-worker -- startUsageBackend installs a process-wide Electron callback with no reset.
import { expect, it, vi } from 'vitest'

// Main starts the usage backend only when it owns the core itself (serve mode included); with
// ORCA_DESKTOP_CORE_OWNER=backend set, a role-less child would boot a second runtime core.
const { roles } = vi.hoisted(() => {
  const roles: (string | undefined)[] = []
  return { roles }
})

vi.mock('../../shared/backend/desktop-core-owner-switch', () => ({
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
}))
vi.mock('../backend-desktop/backend-supervisor', () => ({
  BackendSupervisor: class {
    constructor(_store: unknown, options?: { role?: string }) {
      roles.push(options?.role)
    }
    callControl(): Promise<unknown> {
      return Promise.resolve(null)
    }
    automationClient(): unknown {
      return {}
    }
  }
}))

import { startUsageBackend } from './main-process-observers'
import { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'

it('starts a usage-role child even with the backend-owner switch set', () => {
  // The mocked supervisor never reads it.
  const history: UsageWorktreeHistory = Object.create(UsageWorktreeHistory.prototype)
  startUsageBackend(history)
  expect(roles).toEqual(['usage'])
})
