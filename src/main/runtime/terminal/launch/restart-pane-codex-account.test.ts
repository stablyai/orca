import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { RestoredPane, StartedPty } from '../recovery/restored-pane-start'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import {
  noCodexResumeLaunch,
  prepareCodexResumeHome,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch
} from '../../../ipc/pty/host-env/codex-resume'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
import { prepareRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-preflight'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'

const TAB_ID = 'tab_codex_restart'
const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const THREAD_ID = '00000000-0000-4000-8000-000000000786'

class RestartPaneProbe extends OrcaRuntimeService {
  startPaneForCommand(
    command: WindowLayoutCommand,
    pane: RestoredPane
  ): Promise<StartedPty | null> {
    return this.startLayoutCommandPane(command, pane)
  }
}

describe('main-owned restartPane Codex account selection', () => {
  let dataDir = ''

  beforeEach(async () => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    dataDir = await mkdtemp(join(tmpdir(), 'orca-restart-pane-codex-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', dataDir)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    if (dataDir) {
      await rm(dataDir, { recursive: true, force: true })
      dataDir = ''
    }
  })

  async function runPaneCommand(opts: {
    commandType: 'restartPane' | 'startPane'
    shareHistoryAcrossAccounts: boolean
  }) {
    const repoPath = join(dataDir, 'repo')
    const worktreeId = `repo::${repoPath}`
    const repo = {
      id: 'repo',
      path: repoPath,
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 1,
      kind: 'folder' as const
    }
    const sharedSessions = join(dataDir, 'shared-sessions')
    const homeA = join(dataDir, 'codex-account-a')
    const homeB = join(dataDir, 'codex-account-b')
    const rolloutDir = join(sharedSessions, '2026', '12', '16')
    const rolloutPathA = join(
      homeA,
      'sessions',
      '2026',
      '12',
      '16',
      `rollout-2026-12-16T00-00-00-${THREAD_ID}.jsonl`
    )
    await mkdir(repoPath, { recursive: true })
    await mkdir(rolloutDir, { recursive: true })
    await mkdir(homeA, { recursive: true })
    await mkdir(homeB, { recursive: true })
    await symlink(
      sharedSessions,
      join(homeA, 'sessions'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await symlink(
      sharedSessions,
      join(homeB, 'sessions'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await writeFile(
      join(rolloutDir, `rollout-2026-12-16T00-00-00-${THREAD_ID}.jsonl`),
      `${JSON.stringify({ type: 'session_meta', payload: { id: THREAD_ID, cwd: repoPath } })}\n`
    )

    const settings: GlobalSettings = {
      ...getDefaultSettings(dataDir),
      automaticAccountSwitching: false,
      codexShareHistoryAcrossAccounts: opts.shareHistoryAcrossAccounts
    }

    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: TAB_ID,
            ptyId: null,
            worktreeId,
            title: 'Codex',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            launchAgent: 'codex'
          }
        ]
      },
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          activeLeafId: LEAF_ID,
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
      },
      sleepingAgentSessionsByPaneKey: {
        [PANE_KEY]: {
          worktreeId,
          tabId: TAB_ID,
          paneKey: PANE_KEY,
          agent: 'codex',
          origin: 'live',
          prompt: '',
          state: 'done',
          capturedAt: 1,
          updatedAt: 1,
          providerSession: {
            key: 'session_id',
            id: THREAD_ID,
            transcriptPath: rolloutPathA
          }
        }
      }
    }

    const store = withDurableRuntimeStore(
      withRuntimePaneAdmission({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => ['local'],
        setWorkspaceSession: (next: WorkspaceSessionState) => {
          session = next
        },
        getSettings: () => settings,
        getRepos: () => [repo],
        getRepo: (id: string) => (id === repo.id ? repo : undefined),
        getAllWorktreeMeta: () => ({}),
        setWorktreeMeta: (_target: unknown, updates: Record<string, unknown>) => updates,
        persistPtyBinding: () => true,
        flushOrThrow: () => undefined
      })
    )

    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        getHostCodexHomePathsForSessionDiscovery: () => [homeA, homeB],
        getRetainedHostCodexHookHomePaths: () => [homeA],
        isHostSystemDefaultRealHomeSelected: () => false,
        prepareAccountHistoryForPinnedHome: async () => {},
        resolveSelectedHostAccountCodexHomePathForResume: () => homeB
      })
    })

    const spawnDeps = {
      ...makeRuntimePtySpawnTestDeps(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store covers binding persistence checks in preflight.
      store: store as never,
      getSettings: () => settings,
      getSelectedCodexHomePath: () => homeB,
      prepareCodexResumeHome: (args: Parameters<typeof prepareCodexResumeHome>[1]) =>
        prepareCodexResumeHome(prepareCodexSessionResumeForLaunch, args),
      resolveCodexResumeLaunch,
      noCodexResumeLaunch,
      reconcileSharedRuntimeResumeHome
    }

    let capturedSelectedHome: string | null = null
    let capturedCommand: string | undefined

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store covers all runtime methods used by pane start.
    const runtime = new RestartPaneProbe(store as never)
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      spawn: async (spawnArgs) => {
        const ctx = createRuntimePtySpawnState(spawnDeps, spawnArgs)
        await prepareRuntimePtySpawn(ctx)
        capturedSelectedHome = ctx.selectedCodexHomePath
        capturedCommand = ctx.launchCommand
        const ptyId = 'pty-restarted'
        session = {
          ...session,
          terminalLayoutsByTabId: {
            ...session.terminalLayoutsByTabId,
            [TAB_ID]: {
              ...session.terminalLayoutsByTabId[TAB_ID]!,
              ptyIdsByLeafId: { [LEAF_ID]: ptyId }
            }
          }
        }
        runtime.registerPty(ptyId, worktreeId, null, { tabId: TAB_ID, leafId: LEAF_ID })
        return { id: ptyId }
      }
    })

    const command: WindowLayoutCommand =
      opts.commandType === 'restartPane'
        ? { type: 'restartPane', workspace: worktreeId, tabId: TAB_ID, paneKey: PANE_KEY }
        : { type: 'startPane', workspace: worktreeId, tabId: TAB_ID, paneKey: PANE_KEY }

    await runtime.startPaneForCommand(command, {
      worktreeId,
      tabId: TAB_ID,
      leafId: LEAF_ID
    })

    return { homeA, homeB, capturedSelectedHome, capturedCommand }
  }

  it('resumes the thread on the manually selected Codex account when history is shared', async () => {
    const { homeB, capturedSelectedHome, capturedCommand } = await runPaneCommand({
      commandType: 'restartPane',
      shareHistoryAcrossAccounts: true
    })

    expect(capturedSelectedHome).toBe(homeB)
    expect(capturedCommand).toContain(THREAD_ID)
  })

  it('keeps the original account when shared history is disabled', async () => {
    const { homeA, capturedSelectedHome, capturedCommand } = await runPaneCommand({
      commandType: 'restartPane',
      shareHistoryAcrossAccounts: false
    })

    expect(capturedSelectedHome).toBe(homeA)
    expect(capturedCommand).toContain(THREAD_ID)
  })

  it('does not switch accounts on a non-restart startPane after a manual account switch', async () => {
    const { homeA, capturedSelectedHome, capturedCommand } = await runPaneCommand({
      commandType: 'startPane',
      shareHistoryAcrossAccounts: true
    })

    expect(capturedSelectedHome).toBe(homeA)
    expect(capturedCommand).toContain(THREAD_ID)
  })
})
