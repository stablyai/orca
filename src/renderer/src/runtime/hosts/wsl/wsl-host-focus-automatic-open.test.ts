import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hydrateStartupSessionStores } from '@/app-shell/startup/startup-session-stores'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { migrateRestoredEditorFileOwner } from '@/lib/editor/file-operations/migrate-restored-editor-file-owner'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { registerWslHostIpcBridge } from './wsl-host-ipc-bridge'

vi.mock('@/runtime/hosts/wsl/use-wsl-hosts-enabled', () => ({ selectWslHostsConnect: () => true }))

const hostId = 'runtime:wsl%3Aqarun'
const row = (name: string) => ({
  id: `repo::/${name}`,
  repoId: 'repo',
  hostId,
  path: `/${name}`,
  displayName: name,
  branch: name,
  linkedIssue: null
})
const reports: { environmentId: string | null; automatic?: boolean }[] = []
const unsubs: (() => void)[] = []

beforeEach(() => {
  reports.length = 0
  vi.stubGlobal('window', {
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
    api: {
      runtimeEnvironments: {
        wslHosts: {
          onStatusChanged: () => () => {},
          getStatuses: async () => [],
          setVisibleWork: async () => {},
          focusHost: async (report: (typeof reports)[number]) => void reports.push(report)
        }
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opens under test read only these fields of the rows.
  useAppStore.setState({
    activeView: 'terminal',
    workspaceSessionReady: true,
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', executionHostId: hostId }],
    worktreesByRepo: { repo: [row('restored'), row('other')] },
    runtimeEnvironments: [{ id: 'wsl:qarun', orcadDeployment: { kind: 'wsl' } }],
    fetchPRForBranch: async () => null
  } as unknown as Partial<AppState>)
  registerWslHostIpcBridge(unsubs)
})

afterEach(() => {
  unsubs.splice(0).forEach((unsub) => unsub())
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

/** Two files in the restored workspace that belong to the other one. */
const strayFile = (name: string) => ({
  id: name,
  filePath: `/other/${name}`,
  relativePath: `/other/${name}`,
  worktreeId: 'repo::/restored',
  runtimeEnvironmentId: 'wsl:qarun',
  language: 'typescript',
  isDirty: false,
  mode: 'edit' as const
})

async function moveToItsWorkspace(name: string): Promise<void> {
  const route = findWorkspaceFileRoute(useAppStore.getState(), hostId, `/other/${name}`)
  expect(route?.worktreeId).toBe('repo::/other')
  expect(await migrateRestoredEditorFileOwner(name, route!, 'wsl:qarun')).toMatchObject({
    ok: true
  })
  expect(useAppStore.getState().activeWorktreeId).toBe('repo::/other')
}

function restore(): void {
  const nothing = (): void => {}
  hydrateStartupSessionStores(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration calls only these actions.
    {
      hydrateWorkspaceSession: () =>
        useAppStore.setState({
          activeRepoId: 'repo',
          activeWorktreeId: 'repo::/restored',
          activeWorkspaceExecutionHostId: hostId
        }),
      hydrateTabsSession: nothing,
      hydrateEditorSession: () =>
        useAppStore.setState({
          openFiles: [strayFile('front.ts'), strayFile('behind.ts')],
          activeFileId: 'front.ts'
        }),
      hydrateBrowserSession: nothing
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration passes the session through and reads only these fields.
    { session: { tabsByWorktree: {} }, hydratedMainOwnedSessionsByHost: {} } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only starts the streams.
    { startHydratedWorkspaceLayoutStreams: nothing } as never
  )
}

it('reports a restored workspace as automatic until the user picks it', () => {
  restore()
  expect(reports).toEqual([{ environmentId: 'wsl:qarun', automatic: true }])

  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  expect(reports.slice(1)).toEqual([{ environmentId: 'wsl:qarun', automatic: false }])
})

it("reports a deletion's successor as automatic, and an unmarked open as the user's", () => {
  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  expect(reports).toEqual([{ environmentId: 'wsl:qarun', automatic: false }])

  const target = { id: 'repo::/restored', hostId } as const
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the successor pick reads only isDeleting.
    deleteStateByWorktreeId: {
      'repo::/restored': { isDeleting: true, error: null, canForceDelete: false, hostId }
    } as never
  })
  leaveActiveWorktreeBeingDeleted([target])
  expect(useAppStore.getState().activeWorktreeId).toBe('repo::/other')
  expect(reports.slice(1)).toEqual([{ environmentId: 'wsl:qarun', automatic: true }])
})

it('reports the workspace of the restored editor in front as automatic', async () => {
  restore()
  await moveToItsWorkspace('front.ts')
  expect(reports).toEqual([
    { environmentId: 'wsl:qarun', automatic: true },
    { environmentId: 'wsl:qarun', automatic: true }
  ])
})

it("reports the workspace of a restored editor the user clicked as the user's", async () => {
  restore()
  useAppStore.getState().setActiveFile('behind.ts')
  await moveToItsWorkspace('behind.ts')
  expect(reports.at(-1)).toEqual({ environmentId: 'wsl:qarun', automatic: false })
})
