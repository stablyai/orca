import { recordCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { vi } from 'vitest'
import * as processTableSnapshotReader from '#shared/process-observation/tables/process-table-snapshot-reader'
import * as windowsProcessRows from '../../../providers/foreground/windows/process-rows'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import * as sessionFileListing from '../../../codex/history/rollouts/codex-session-file-listing'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WRITER_LOCKS } from '../../../codex/history/shared-store/codex-thread-writer-locks'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  noCodexResumeLaunch,
  prepareCodexResumeHome,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch
} from '../../../pty/host-env/codex-resume'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
export const THREAD_ID = '00000000-0000-4000-8000-000000000786'
export const TAB_ID = 'tab_codex_restart'
export const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

export function codexSession(
  worktreeId: string,
  ptyId: string,
  rolloutPathA: string,
  opts?: {
    agent?: 'codex' | null
    tabLaunchAgent?: 'codex'
    hookOnly?: boolean
    state?: 'done' | 'working'
    moved?: true
  }
): WorkspaceSessionState {
  const agent = opts?.agent === undefined ? 'codex' : opts.agent
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: TAB_ID,
          ptyId: opts?.moved ? null : ptyId,
          worktreeId,
          title: 'Codex',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          ...(opts?.tabLaunchAgent ? { launchAgent: opts.tabLaunchAgent } : {})
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: opts?.moved ? {} : { [LEAF_ID]: ptyId }
      }
    },
    ...(opts?.moved
      ? { localOnlyScrollbackByTabId: { [TAB_ID]: { [LEAF_ID]: 'moved pane output\r\n' } } }
      : {}),
    sleepingAgentSessionsByPaneKey:
      agent && !opts?.hookOnly
        ? {
            [PANE_KEY]: {
              worktreeId,
              tabId: TAB_ID,
              paneKey: PANE_KEY,
              agent,
              origin: 'live',
              prompt: '',
              state: opts?.state ?? 'done',
              capturedAt: 1,
              updatedAt: 1,
              providerSession: { key: 'session_id', id: THREAD_ID, transcriptPath: rolloutPathA }
            }
          }
        : {}
  }
}

export function codexSpawnDeps(settings: GlobalSettings, homeA: string, homeB: string) {
  const selected = () =>
    settings.codexManagedAccounts?.find((a) => a.id === settings.activeCodexManagedAccountId)
      ?.managedHomePath ?? (settings.activeCodexManagedAccountId === 'acc-a' ? homeA : homeB)
  const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
    getSettings: () => settings,
    advanceBlockedSelection: async () => {
      const host = settings.codexManagedAccounts?.findLast(
        ({ id }) =>
          id !== settings.activeCodexManagedAccountId && !settings.accountCooldowns?.codex?.[id]
      )?.id
      if (!host) {
        return false
      }
      settings.activeCodexManagedAccountId = host
      settings.activeCodexManagedAccountIdsByRuntime = { host, wsl: {} }
      return true
    },
    getRuntimeHome: () => ({
      getHostCodexHomePathsForSessionDiscovery: () =>
        settings.codexManagedAccounts?.length
          ? settings.codexManagedAccounts.map((a) => a.managedHomePath)
          : [homeA, homeB],
      getRetainedHostCodexHookHomePaths: () =>
        settings.codexManagedAccounts?.some((a) => a.id === 'acc-a') ? [homeA] : [],
      isHostSystemDefaultRealHomeSelected: () => false,
      prepareAccountHistoryForPinnedHome: async () => {},
      resolveSelectedHostAccountCodexHomePathForResume: selected
    })
  })
  return {
    ...makeRuntimePtySpawnTestDeps(),
    getSettings: () => settings,
    getSelectedCodexHomePath: selected,
    prepareCodexResumeHome: (args: Parameters<typeof prepareCodexResumeHome>[1]) =>
      prepareCodexResumeHome(prepareCodexSessionResumeForLaunch, args),
    resolveCodexResumeLaunch,
    noCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome
  }
}

/** Codex homes A and B share one sessions dir; the pane runs a thread from A while B is selected. */
export async function codexAccountHomes(dataDir: string, repoPath: string, move: boolean) {
  const sharedSessions = join(dataDir, 'shared-sessions')
  const homeA = join(dataDir, 'codex-account-a')
  const homeB = join(dataDir, 'codex-account-b')
  const rolloutName = `rollout-2026-12-16T00-00-00-${THREAD_ID}.jsonl`
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(join(sharedSessions, '2026', '12', '16'), { recursive: true })
  await mkdir(homeA)
  await mkdir(homeB)
  await symlink(sharedSessions, join(homeA, 'sessions'), linkType)
  await symlink(sharedSessions, join(homeB, 'sessions'), linkType)
  await writeFile(
    join(sharedSessions, '2026', '12', '16', rolloutName),
    `${JSON.stringify({ type: 'session_meta', payload: { id: THREAD_ID, cwd: repoPath } })}\n`
  )
  if (move) {
    const locks = join(dataDir, 'shared-locks')
    await Promise.all([
      mkdir(locks, { recursive: true }),
      mkdir(join(dataDir, 'home', '.codex'), { recursive: true })
    ])
    await Promise.all([homeA, homeB].map((h) => symlink(locks, join(h, WRITER_LOCKS), linkType)))
  }
  return { homeA, homeB, rolloutPathA: join(homeA, 'sessions', '2026', '12', '16', rolloutName) }
}

export async function addAccountC(dataDir: string, settings: GlobalSettings) {
  const home = join(dataDir, 'codex-account-c')
  await mkdir(home)
  await symlink(join(dataDir, 'shared-sessions'), join(home, 'sessions'), 'dir')
  settings.codexManagedAccounts!.push({
    ...settings.codexManagedAccounts![1],
    id: 'acc-c',
    managedHomePath: home
  })
  return home
}

export async function prepareParentPath(
  env: {
    saved: () => { providerSession: { transcriptPath?: string } }
    stoppedAndWaited: string[]
  },
  mode: string
) {
  const session = env.saved().providerSession
  if (mode === '/review') {
    session.transcriptPath = session.transcriptPath!.replace(
      THREAD_ID,
      '00000000-0000-4000-8000-000000000999'
    )
    await writeFile(session.transcriptPath, '{"type":"session_meta"}\n')
  } else if (mode === 'pathless') {
    delete session.transcriptPath
  }
  const original = sessionFileListing.listCodexSessionRolloutFilesIncrementally
  const listedBeforeStop: boolean[] = []
  vi.spyOn(sessionFileListing, 'listCodexSessionRolloutFilesIncrementally').mockImplementation(
    (...args) => {
      listedBeforeStop.push(env.stoppedAndWaited.length === 0)
      return original(...args)
    }
  )
  return listedBeforeStop
}

export const recoveryCases = [
  ['saved', 'known'],
  ['pathless', 'known'],
  ['/review', 'known'],
  ['pathless', 'unrecorded'],
  ['/review', 'unrecorded'],
  ['pathless', 'removed'],
  ['/review', 'removed'],
  ['pathless', 'spent'],
  ['saved', 'spent']
] as const

export async function recoveryHome(
  dataDir: string,
  settings: GlobalSettings,
  ptyId: string,
  owner: string,
  homeA: string
) {
  if (owner === 'known') {
    return homeA
  }
  const homeC = await addAccountC(dataDir, settings)
  if (owner === 'unrecorded') {
    recordCodexPaneAccount(ptyId, { selectionKey: 'host', accountId: 'acc-a' })
  } else if (owner === 'removed') {
    settings.codexManagedAccounts = settings.codexManagedAccounts!.filter((a) => a.id !== 'acc-a')
  } else {
    settings.accountCooldowns = { codex: { 'acc-a': Date.now() + 60000 } }
  }
  return homeC
}

export function stubCodexPromptEditor(
  controller: RuntimePtyController,
  ptyId: string,
  editorCommand = '/bin/bash /x/myeditor /home/u/.codex/editor/.tmprZHXRB.md'
): () => void {
  controller.listProcesses = async () => [{ id: ptyId, rootProcessId: 100, cwd: '', title: '' }]
  let open = true
  const rows = () => [
    { pid: 100, ppid: 1, stat: 'S', command: 'zsh' },
    { pid: 200, ppid: 100, stat: 'S', command: 'codex' },
    ...(open ? [{ pid: 300, ppid: 200, stat: 'S', command: editorCommand }] : [])
  ]
  if (process.platform === 'win32') {
    vi.spyOn(windowsProcessRows, 'queryWindowsPaneProcessInventory').mockImplementation(
      async () => ({
        candidates: rows()
          .filter((row) => row.pid !== 100)
          .map((row, index) => ({ ...row, name: 'notepad.exe', depth: index + 1 })),
        anchorRow: null
      })
    )
  } else {
    vi.spyOn(processTableSnapshotReader, 'getShellForegroundSnapshotAfter').mockImplementation(
      async () => rows()
    )
  }
  return () => {
    open = false
  }
}

export async function switchToAccountC(dataDir: string, settings: GlobalSettings): Promise<string> {
  const homeC = await addAccountC(dataDir, settings)
  settings.activeCodexManagedAccountId = 'acc-c'
  settings.activeCodexManagedAccountIdsByRuntime = { host: 'acc-c', wsl: {} }
  return homeC
}
