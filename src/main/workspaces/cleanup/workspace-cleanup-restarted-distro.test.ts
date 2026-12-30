import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type * as DistroCatalog from '../../wsl/discovery/distro-catalog'
import { resolveRunningWslDistros } from '../../wsl/discovery/wsl-running-distro-cache'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-path-blocked-distro'
import { evaluateWorkspaceCleanupPass } from './workspace-cleanup-enabled-rules'

const list = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []))
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it('sees a distro that was started outside Orca just before the run', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const state = async () => (await blockedWslDistroForPath('', 'made-up'))?.state ?? 'running'
  expect(await state()).toBe('stopped')
  list.mockResolvedValue(['made-up'])
  const duringRun = new Array<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pass over no project asks the runtime only for its worktrees.
  const runtime = {
    parts: {
      events: { clientEvents: { on: () => () => {} } },
      host: { readStoreInstallationId: async () => undefined },
      overview: {
        getWorktreePs: async () => {
          duringRun.push(await state())
          return { truncated: false, worktrees: [] }
        }
      }
    }
  } as unknown as OrcaRuntimeService
  await evaluateWorkspaceCleanupPass({
    store: partialRuntimeStore({ getProjects: () => [], getSettings: () => ({}) }),
    runtime,
    historyDirectory: tmpdir(),
    globalRules: getDefaultWorkspaceCleanupRules(),
    now: 0
  })
  expect(new Set(duringRun)).toEqual(new Set(['running']))
})
