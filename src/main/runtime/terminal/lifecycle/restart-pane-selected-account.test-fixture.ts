import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WRITER_LOCKS } from '../../../codex/history/shared-store/codex-thread-writer-locks'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  noCodexResumeLaunch,
  prepareCodexResumeHome,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch
} from '../../../pty/host-env/codex-resume'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
export const THREAD_ID = '00000000-0000-4000-8000-000000000786'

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
      getHostCodexHomePathsForSessionDiscovery: () => [homeA, homeB],
      getRetainedHostCodexHookHomePaths: () => [homeA],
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
