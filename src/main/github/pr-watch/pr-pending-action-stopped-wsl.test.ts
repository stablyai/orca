// Resuming a chat's PR action is no user act (E9): a project whose Git runs in a stopped WSL distro
// defers the action instead of running Git in that distro.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))

import { PRPendingActionResume } from './pr-pending-action-resume'
import type { PRPendingActionRow } from './pr-pending-actions'
import type { PRPendingActionResumeDeps } from './pr-pending-action-types'
import { resetWslStoppedDistroHoldsForTests } from '../../wsl/filesystem/wsl-stopped-distro-hold'

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("defers a Windows-drive project's PR action while its WSL runtime distro is stopped", async () => {
  const row: PRPendingActionRow = {
    chatId: 'chat-1',
    anchor: { itemId: 'item-1', revision: 1 },
    obligations: [
      {
        kind: 'pushed',
        target: { branch: 'feature' },
        evidence: { newSha: 'abc', remote: null, remoteUrl: null }
      }
    ],
    finishedAt: 0,
    resolveDeadlineAt: 60_000,
    verifyDeadlineAt: 60_000,
    attempts: 0
  }
  let due = [row]
  const writes: { kind: string }[] = []
  const resolvePushRemote = vi.fn(async () => null)
  const deps = {
    database: {
      readOnly: false,
      isClosed: false,
      read: async (operation: { kind: string }) => {
        if (operation.kind !== 'due') {
          return null
        }
        const rows = due
        due = []
        return rows
      },
      write: async (operation: { kind: string }) => {
        writes.push(operation)
      }
    },
    chatExists: () => true,
    chatWorkspace: async () => ({
      repoId: 'repo',
      repoPath: 'C:\\src\\app',
      checkoutPath: 'C:\\src\\app',
      repoKind: 'git' as const,
      branch: 'feature',
      connectionId: null,
      wslDistro: 'Ubuntu'
    }),
    resolvePushRemote,
    settle: vi.fn(async () => {}),
    logger: { warn: () => {} },
    now: () => 0
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a deferred row reads only these deps.
  const resume = new PRPendingActionResume(deps as unknown as PRPendingActionResumeDeps)

  resume.drain()
  await vi.waitFor(() => expect(writes.map((write) => write.kind)).toContain('defer'))
  resume.clear()

  expect(resolvePushRemote).not.toHaveBeenCalled()
})
