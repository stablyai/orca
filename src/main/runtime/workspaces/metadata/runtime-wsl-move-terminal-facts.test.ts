import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../../terminal/lifecycle/pty-controller-inventory-budget'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PTY = 'pty-restored'

let folder: string
afterEach(() => {
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

/** A relaunch: the session binds a restored pane the window has not reopened, so main has no record. */
function relaunchedRuntime(
  listProcesses: () => Promise<{ id: string; cwd: string; title: string }[]>
) {
  folder = mkdtempSync(join(tmpdir(), 'orca-wsl-move-census-'))
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: [
        {
          id: TAB,
          ptyId: PTY,
          worktreeId: WORKSPACE,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: PTY }
      }
    }
  }
  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const runtime = new OrcaRuntimeService(
    withDurableRuntimeStore(
      partialRuntimeStore({
        getProjectGroups: () => [],
        getFolderWorkspaces: () => [workspace],
        getFolderWorkspace: () => workspace,
        getWorkspaceSession: () => session,
        setWorkspaceSession: () => {},
        flushOrThrow: () => {}
      })
    )
  )
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses
  })
  return runtime
}

const livePtyIds = (runtime: OrcaRuntimeService): string[] =>
  runtime.listWslMoveLiveTerminals([WORKSPACE]).map((terminal) => terminal.ptyId)

describe("a WSL move's terminal census", () => {
  it('records a restored pane the window has not reopened, for the gate to judge', async () => {
    const runtime = relaunchedRuntime(async () => [{ id: PTY, cwd: folder, title: '' }])
    expect(livePtyIds(runtime)).toEqual([])
    await expect(runtime.refreshWslMoveLiveTerminals()).resolves.toBe(true)
    expect(livePtyIds(runtime)).toEqual([PTY])
  })

  it('fails when the daemon inventory throws', async () => {
    const runtime = relaunchedRuntime(async () => {
      throw new Error('daemon gone')
    })
    await expect(runtime.refreshWslMoveLiveTerminals()).resolves.toBe(false)
  })

  it('fails, within the inventory list budget, when the daemon never answers', async () => {
    vi.useFakeTimers()
    const runtime = relaunchedRuntime(() => new Promise(() => {}))
    const census = runtime.refreshWslMoveLiveTerminals()
    await vi.advanceTimersByTimeAsync(PTY_CONTROLLER_LIST_TIMEOUT_MS + 1)
    await expect(census).resolves.toBe(false)
  })
})

describe('the census right after a Sleep', () => {
  it('reads again when the first listing does not finish in time', async () => {
    vi.useFakeTimers()
    const listProcesses = vi.fn(async () => [{ id: PTY, cwd: folder, title: '' }])
    listProcesses.mockImplementationOnce(() => new Promise(() => {}))
    const runtime = relaunchedRuntime(listProcesses)
    const census = runtime.refreshWslMoveLiveTerminalsAfterSleep()
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(census).resolves.toBe(true)
    expect(livePtyIds(runtime)).toEqual([PTY])
  })

  it('reads again when a terminal exits during the listing', async () => {
    vi.useFakeTimers()
    const listProcesses = vi.fn(async () => [{ id: PTY, cwd: folder, title: '' }])
    const runtime = relaunchedRuntime(listProcesses)
    listProcesses.mockImplementationOnce(async () => {
      await runtime.onPtyExit('pty-closing', 0)
      return []
    })
    const census = runtime.refreshWslMoveLiveTerminalsAfterSleep()
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(census).resolves.toBe(true)
    expect(livePtyIds(runtime)).toEqual([PTY])
  })

  it('gives up when the terminals stay unreadable', async () => {
    vi.useFakeTimers()
    const runtime = relaunchedRuntime(() => new Promise(() => {}))
    const census = runtime.refreshWslMoveLiveTerminalsAfterSleep()
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(census).resolves.toBe(false)
  })
})
