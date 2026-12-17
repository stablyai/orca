import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { startCodexThreadLockProbe, WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import type { PrepareCodexSessionResume } from '../../../ipc/pty/host-env/types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'

/** Verify possible destinations while the original rollout is still being written. */
export async function verifyCodexResumeHomeProfiles(args: {
  check: NonNullable<Parameters<PrepareCodexSessionResume>[0]['restartProfileCheck']>
  sourceHome: string
  selectedHome?: string
  systemHomePath: string
  managedHome: string
  runtimeHome: Pick<
    CodexRuntimeHomeService,
    'getRetainedHostCodexHookHomePaths' | 'isHostSystemDefaultRealHomeSelected'
  >
}): Promise<string> {
  const { check, sourceHome, selectedHome, systemHomePath, managedHome, runtimeHome } = args
  const expectedHome = selectedHome ?? sourceHome
  const homes = new Set([expectedHome])
  // A Windows account restart can fall back if it cannot prove the old writer exited.
  const fallback = check.windowsFallback
  if (fallback) {
    homes.add(sourceHome)
    if (fallback.homeRoute === 'real-home') {
      homes.add(systemHomePath)
    } else if (fallback.homeRoute) {
      const [oldHome] = runtimeHome.getRetainedHostCodexHookHomePaths([fallback.ptyId])
      if (oldHome) {
        homes.add(oldHome)
      }
    }
  }
  // An unsuccessful legacy migration leaves the resume in the source home.
  if (
    homes.has(sourceHome) &&
    normalizeRuntimePathForComparison(sourceHome) ===
      normalizeRuntimePathForComparison(managedHome) &&
    runtimeHome.isHostSystemDefaultRealHomeSelected()
  ) {
    homes.add(systemHomePath)
  }
  for (const home of homes) {
    await check.verifyHome(home)
  }
  return expectedHome
}

export async function resolveWriterLockDirs(homes: string[], create: boolean) {
  const dirs = new Map<string, string>()
  for (const home of new Set(homes)) {
    const locks = join(home, WRITER_LOCKS)
    if (create) {
      await mkdir(locks, { recursive: true })
    }
    const physical = await realpath(locks)
    dirs.set(normalizeRuntimePathForComparison(physical), physical)
  }
  return [...dirs.values()]
}

export async function probeWindowsCodexThreadWriter(
  dirs: string[],
  threadIds: string[],
  mode: 'check' | 'wait'
) {
  try {
    return (
      await startCodexThreadLockProbe(dirs, false, [], undefined, threadIds, {
        windowsWriterProbe: mode
      })
    )?.answer
  } catch {
    return undefined
  }
}
