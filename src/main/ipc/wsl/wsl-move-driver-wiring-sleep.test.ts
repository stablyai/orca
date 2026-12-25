// What the app hands a move's Sleep, and a drive-path conversion's: each has its own rule for a
// workspace that is gone while its terminals cannot be listed.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../runtime/workspaces/catalog/workspace-selector-candidates'
import type * as AppWindowRegistry from '../../window/app-window-registry'
import type { startWslDriveUncConversion } from '../../wsl/filesystem/wsl-drive-unc-conversion-run'

type ConversionDeps = Parameters<typeof startWslDriveUncConversion>[0]
const pause = vi.hoisted((): { error: Error | null } => ({ error: null }))
const conversion = vi.hoisted((): { deps: ConversionDeps | null } => ({ deps: null }))

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../persistence/moving-wsl-projects/startup/wsl-move-main-registration', () => ({
  ensureWslMoveStartupRegisteredInMain: () => {}
}))
vi.mock('../../window/app-window-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof AppWindowRegistry>()),
  mainWindow: () => ({}),
  mainWindowWebContents: () => null
}))
// Sleep finds none of the workspaces, and no chat of theirs.
vi.mock(import('../../window/renderer-relays/project-move-pause'), async (importOriginal) => ({
  ...(await importOriginal()),
  pauseWorkspacesForProjectMove: async (_window, _runtime, ids) => {
    if (pause.error) {
      throw pause.error
    }
    return ids.map((worktreeId) => ({
      worktreeId,
      failure: WORKSPACE_SELECTOR_NOT_FOUND,
      chatFailed: false,
      receipts: [{ executionHostId: 'local', stoppedSessionIds: [] }]
    }))
  }
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ sleepWorkspace: { moveBlockingChats: async () => [] } })
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => true,
  wslHostsOptedIn: () => true
}))
vi.mock('../../orca-profiles/profile-index-store', () => ({
  getOrcaProfileListState: () => ({ activeProfileId: 'p' })
}))
vi.mock('../../wsl/filesystem/wsl-drive-unc-conversion-run', () => ({
  startWslDriveUncConversion: async (deps: ConversionDeps) => {
    conversion.deps = deps
  }
}))

const { createWslMoveDriverDeps } = await import('./wsl-move-driver-wiring')
const { ProjectMovePauseError } = await import('../../window/renderer-relays/project-move-pause')
const { registerWslDriveUncConversionHandlers } =
  await import('./wsl-drive-unc-conversion-handlers')

let root: string
let repoPath: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-move-wiring-sleep-')))
  repoPath = join(root, 'repo')
  mkdirSync(repoPath)
  execFileSync('git', ['init', '-q'], { cwd: repoPath })
})
afterEach(() => {
  pause.error = null
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const id = (path: string) => `repo-1::${path}`

function wiring(savedPath: string, listedAfterSleep: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause reads only these.
  const store = {
    getRepos: () => [
      { id: 'repo-1', path: savedPath, displayName: 'r', badgeColor: '', addedAt: 0 }
    ],
    getWorktreeMeta: () => undefined,
    getSettings: () => ({}),
    getWorkspaceSession: () => ({}),
    listAutomationRuns: () => []
  } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause reads only these.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    getExistingOrchestrationDb: () => null,
    wslMoveTerminals: {
      list: () => [],
      // The listing without the wait answers the opposite, so using it shows.
      refresh: async () => !listedAfterSleep,
      refreshAfterSleep: async () => listedAfterSleep
    }
  } as unknown as OrcaRuntimeService
  return { store, runtime }
}

async function conversionPause(store: Store, runtime: OrcaRuntimeService, workspaceId: string) {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  registerWslDriveUncConversionHandlers(store, runtime, {
    handle: (channel, handler) => void handlers.set(channel, handler)
  })
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause never reaches the sender.
    const args = [{ sender: {} }, { distro: 'Ubuntu', repoIds: ['repo-1'] }] as never[]
    await handlers.get('wslDriveUnc:convert')?.(...args)
  } finally {
    platform.mockRestore()
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.setTimerTickMode('nextTimerAsync')
  return conversion.deps?.pause({
    workspaceIds: [workspaceId],
    workspaceKeys: new Set([workspaceId])
  })
}

it('lets a move, but not a conversion, skip a missing folder whose terminals cannot be listed', async () => {
  const deleted = id(join(root, 'deleted'))
  const { store, runtime } = wiring(repoPath, false)
  const move = createWslMoveDriverDeps(store, runtime, 'user', 'move')
  await expect(move.quiesce.sleepWorkspaces([deleted], [])).resolves.toEqual({
    failedWorktreeIds: []
  })
  await expect(conversionPause(store, runtime, deleted)).resolves.toMatchObject({
    code: 'wsl_move_pause_failed',
    pauseReason: 'workspace_not_found'
  })
})

it('says which terminals a pause had ended when the window then failed it', async () => {
  const slept = { chatFailed: false, receipts: [] }
  pause.error = new ProjectMovePauseError(new Error('project_move_pause_missing_completion'), [
    { ...slept, worktreeId: 'repo-1::/a', terminalsStopped: true },
    { ...slept, worktreeId: 'repo-1::/b' }
  ])
  const { store, runtime } = wiring(repoPath, true)
  const { quiesce } = createWslMoveDriverDeps(store, runtime, 'user', 'move')
  await expect(quiesce.sleepWorkspaces(['repo-1::/a', 'repo-1::/b'], [])).rejects.toMatchObject({
    message: 'project_move_pause_missing_completion',
    terminalsStoppedIn: ['repo-1::/a']
  })
})

it.skipIf(process.platform === 'win32')(
  'skips a project link only when told its real folder was already paused',
  async () => {
    const link = join(root, 'link')
    symlinkSync(repoPath, link)
    const { store, runtime } = wiring(link, true)
    const { quiesce } = createWslMoveDriverDeps(store, runtime, 'user', 'move')
    await expect(quiesce.sleepWorkspaces([id(link)], [id(repoPath)])).resolves.toEqual({
      failedWorktreeIds: []
    })
    await expect(quiesce.sleepWorkspaces([id(link)], [])).resolves.toMatchObject({
      failedWorktreeIds: [id(link)]
    })
  }
)
