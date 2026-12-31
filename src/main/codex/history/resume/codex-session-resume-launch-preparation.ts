import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { isPerAccountManagedCodexHome } from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { lstatIfPresent, sameFile } from '../bridges/codex-legacy-session-copy-name-ops'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { codexRolloutLocation } from './codex-rollout-path-in-home'
import { AtomicNoReplaceUnsupportedError } from '../rollouts/codex-rollout-copy'
import {
  resolveTrustedCodexSessionResume,
  trustedCodexResumeHomes
} from './codex-session-resume-home'
import { prepareCodexPinnedLaunchHome as prepareCodexPinnedLaunchHomeWithDeps } from './codex-pinned-launch-home-preparation'
import {
  prepareCodexSessionResume,
  type VerifiedCodexResumeSource
} from './codex-session-resume-preparation'
import { isArchivedCodexRolloutPath, liveCodexRolloutPath } from './codex-rollout-layout'
import {
  cancelCodexThreadArchive,
  isCodexThreadArchived,
  restoreCodexThread
} from '../archive/codex-thread-archive'
import {
  prepareLegacySharedCodexSessionResume,
  settleLegacySessionCopyBeforeResume
} from './codex-legacy-session-resume'
import { prepareCodexAccountRestartResumeWithBases } from './codex-rollout-history-bases'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { ensureCodexDaemonSocketGuard } from '../../configuration/settings/codex-config-mirror'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE,
  codexHomePathsEqual
} from '../../../pty/host-env/codex-home'
import type { PrepareCodexSessionResume } from '../../../pty/host-env/types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { startCodexThreadLockProbe, WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { join, relative } from 'node:path'
import { mkdir, realpath } from 'node:fs/promises'
import { CODEX_WINDOWS_RESTART_UNAVAILABLE } from '../../../pty/host-env/codex-resume'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { threadIdsOf } from '../bridges/codex-legacy-session-copy-writer-locks'
import {
  assertCodexAutomaticResumeOwnerEligible,
  assertCrossHomeSharingAllowed,
  isCodexHostHomeBlocked,
  resolveCodexHostHomeOwner,
  resolveEligibleSelectedCodexTarget,
  type CodexResumeBlockedSelectionInput,
  type CodexSystemResume
} from './codex-resume-account-eligibility'

/** `codex resume` refuses an archived thread, and Orca archives finished workers' threads. */
async function restoreArchivedResumeSource(
  threadId: string,
  source: VerifiedCodexResumeSource
): Promise<VerifiedCodexResumeSource> {
  return isArchivedCodexRolloutPath(source.transcriptPath) &&
    (await restoreCodexThread(threadId, source.homePath))
    ? { ...source, transcriptPath: liveCodexRolloutPath(source.transcriptPath) }
    : source
}

/** An archived thread has no live rollout to tell which account it was saved on. */
async function restoreThreadIfArchived(threadId: string, home: string): Promise<boolean> {
  return (await isCodexThreadArchived(threadId, home)) && restoreCodexThread(threadId, home)
}

async function trustedSavedHome(saved: string, homes: string[]) {
  const exact = homes.find((home) => codexHomePathsEqual(home, saved))
  if (exact) {
    return exact
  }
  const physical = await realpath(saved).catch(() => null)
  if (physical) {
    for (const home of homes) {
      if (codexHomePathsEqual(await realpath(home).catch(() => null), physical)) {
        return home
      }
    }
  }
  return undefined
}

async function restoreAccountRollout(
  home: string,
  path: string,
  systemHome: string,
  systemPath: string,
  sharingEnabled: boolean
) {
  try {
    if (await lstatIfPresent(path)) {
      return 'missing'
    }
    if (sharingEnabled) {
      return 'system'
    }
    const source = await resolveTrustedCodexSessionResume({
      transcriptPath: systemPath,
      trustedCodexHomes: [systemHome],
      requireReadable: true
    })
    if (!source) {
      return 'missing'
    }
    await prepareCodexAccountRestartResumeWithBases({
      sourceHome: systemHome,
      transcriptPath: source.transcriptPath,
      targetHome: home,
      systemCodexHomePath: systemHome
    })
    return 'restored'
  } catch (error) {
    const cause = error instanceof Error && error.cause
    if (cause instanceof AtomicNoReplaceUnsupportedError) {
      const code = errnoCodeOrUnknown(cause.cause)
      // Linux reports EPERM when the filesystem lacks hard links.
      if (code !== 'EACCES' && (code !== 'EPERM' || process.platform === 'linux')) {
        return 'system'
      }
    }
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE, { cause: error })
  }
}

async function resolveWriterLockDirs(homes: string[], create: boolean) {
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

async function probeWindowsCodexThreadWriter(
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

let accountFileChecks = Promise.resolve()
const hung = new Set<string>()

function requireAccountFileCapacity(id: string): void {
  if (hung.has(id) || hung.size >= 2) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
}

export function createCodexSessionResumeLaunchPreparation(deps: {
  getRuntimeHome: () => Pick<
    CodexRuntimeHomeService,
    | 'getHostCodexHomePathsForSessionDiscovery'
    | 'getRetainedHostCodexHookHomePaths'
    | 'isHostSystemDefaultRealHomeSelected'
    | 'prepareAccountHistoryForPinnedHome'
    | 'resolveSelectedHostAccountCodexHomePathForResume'
  > | null
  getSettings: () => GlobalSettings | undefined
  getRateLimits?: () => Pick<RateLimitService, 'cachedAccountUsage'> | null | undefined
  advanceBlockedSelection?: (input: CodexResumeBlockedSelectionInput) => Promise<boolean>
  now?: () => number
}) {
  function prepareCodexPinnedLaunchHome(
    home: string,
    systemHomePath: string = getSystemCodexHomePath()
  ): Promise<void> {
    return prepareCodexPinnedLaunchHomeWithDeps(
      { ...deps, ensureSocketGuard: ensureCodexDaemonSocketGuard },
      home,
      systemHomePath
    )
  }

  async function prepareCodexSessionResumeForLaunch(
    args: Parameters<PrepareCodexSessionResume>[0],
    systemOnly?: boolean
  ): ReturnType<PrepareCodexSessionResume> {
    const runtimeHome = deps.getRuntimeHome()
    const initialSettings = deps.getSettings()
    if (args.target.runtime === 'wsl' || !runtimeHome || !initialSettings) {
      return null
    }
    const systemHomePath = getSystemCodexHomePath()
    const trustedHomes = systemOnly
      ? [systemHomePath]
      : trustedCodexResumeHomes(runtimeHome, systemHomePath)
    const automaticSwitching = isAutomaticSwitchingOn(initialSettings, 'codex')
    const sharingEnabled = isCodexHistorySharedAcrossAccounts(initialSettings)
    const ordinaryResume = args.useSelectedAccount === undefined && !args.accountRestart
    const effectiveUseSelectedAccount =
      sharingEnabled && (args.useSelectedAccount ?? automaticSwitching)
    // Refuse unreadable selections before provenance matching can choose another account.
    let selectedAccountCodexHome = runtimeHome.resolveSelectedHostAccountCodexHomePathForResume()
    let targetHome = selectedAccountCodexHome ?? systemHomePath
    let { transcriptPath } = args.providerSession
    if (args.accountRestart && transcriptPath) {
      const rollout = parseCodexRolloutThreadId(transcriptPath)
      if (!rollout) {
        throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
      }
      // /review can report the parent thread with the child's rollout.
      if (rollout.threadId !== args.providerSession.id.toLowerCase()) {
        transcriptPath = undefined
      }
    }
    // Before any path check below: a running archive would move the rollout out from under it.
    await cancelCodexThreadArchive(args.providerSession.id)
    const location = transcriptPath && codexRolloutLocation(transcriptPath)
    const saved = location && isPerAccountManagedCodexHome(location.home) ? location : undefined
    let systemPath = saved && join(systemHomePath, saved.tail)
    const savedHome = saved && (await trustedSavedHome(saved.home, trustedHomes.slice(1)))
    if (saved && savedHome && !codexHomePathsEqual(savedHome, saved.home)) {
      transcriptPath = join(savedHome, saved.tail)
    }
    if (args.savedCodexAccountId) {
      transcriptPath = await repairSystemPath(transcriptPath, args.savedCodexAccountId)
    }
    async function repairSystemPath(path: string | undefined, id: string) {
      if (systemOnly || automaticSwitching || args.accountRestart || args.useSelectedAccount) {
        return path
      }
      if (!path || !location || !codexHomePathsEqual(location.home, systemHomePath)) {
        return path
      }
      const home = initialSettings?.codexManagedAccounts.find((a) => a.id === id)?.managedHomePath
      if (!home || !trustedHomes.some((trusted) => codexHomePathsEqual(trusted, home))) {
        throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      }
      requireAccountFileCapacity(id)
      let system = await lstatIfPresent(path).catch(() => null)
      if (!system && (await restoreThreadIfArchived(args.providerSession.id, home))) {
        system = await lstatIfPresent(path).catch(() => null)
      }
      if (!system?.isFile()) {
        return path
      }
      const candidate = join(home, location.tail)
      const repair = accountFileChecks.then(async () => {
        requireAccountFileCapacity(id)
        const current = deps.getSettings()
        if (!current || resolveCodexHostHomeOwner(home, systemHomePath, current) !== id) {
          throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        }
        // Let a busy main thread deliver completed reads before declaring a stall.
        let timer: ReturnType<typeof setTimeout>
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(() => setImmediate(resolve), 500)
        })
        const read = lstatIfPresent(candidate)
        const account = await Promise.race([read, timeout]).finally(() => clearTimeout(timer))
        if (account === undefined) {
          hung.add(id)
          const clear = () => hung.delete(id)
          void read.then(clear, clear)
          throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
        }
        return account?.isFile() && sameFile(account, system) ? candidate : path
      })
      accountFileChecks = repair.then(
        () => undefined,
        () => undefined
      )
      return repair.catch((cause) => {
        throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE, { cause })
      })
    }
    await settleLegacySessionCopyBeforeResume(transcriptPath, resolveOrcaManagedCodexHomePath())
    let systemResume: CodexSystemResume | undefined
    const usage = () => deps.getRateLimits?.()?.cachedAccountUsage('codex', true)
    const now = () => (deps.now ?? Date.now)()
    const isHomeBlocked = (home: string) =>
      isCodexHostHomeBlocked(
        home,
        systemHomePath,
        deps.getSettings(),
        usage(),
        now(),
        systemResume,
        true
      )
    let keptOldAccount = false
    let expectedSelectedAccountId: string | null | undefined
    let requireEligibleAutomaticAccount = false
    let requireCrossHomeSharing = false
    const assertAutomaticOwnerEligible = (launchCodexHomePath: string | null): void =>
      assertCodexAutomaticResumeOwnerEligible({
        launchCodexHomePath,
        systemCodexHomePath: systemHomePath,
        expectedSelectedAccountId,
        requireSharing: requireCrossHomeSharing,
        automaticRedirect: requireCrossHomeSharing && ordinaryResume,
        systemResume,
        settings: deps.getSettings(),
        observations: usage(),
        now: now()
      })
    const resume: Parameters<typeof prepareCodexSessionResume>[0] = {
      sessionId: args.providerSession.id,
      transcriptPath,
      trustedCodexHomes: trustedHomes,
      getSelectedAccountCodexHome: () => selectedAccountCodexHome,
      systemCodexHomePath: systemHomePath,
      sharedRuntimeCodexHomePath: getOrcaManagedCodexHomePath(),
      resolveVerifiedResumeHome: async (source) => {
        const sessionSource = await restoreArchivedResumeSource(args.providerSession.id, source)
        if (ordinaryResume && codexHomePathsEqual(sessionSource.homePath, systemHomePath)) {
          systemResume = { launchEnv: args.launchEnv }
        }
        const posixRestart = process.platform !== 'win32' ? args.accountRestart : undefined
        const originalOwner = args.accountRestart
        const originalHomes =
          originalOwner?.homeRoute === 'real-home'
            ? [systemHomePath]
            : originalOwner?.homeRoute
              ? runtimeHome.getRetainedHostCodexHookHomePaths([originalOwner.ptyId])
              : !posixRestart && transcriptPath
                ? [sessionSource.homePath]
                : []
        const oldHome = originalHomes[0] ?? sessionSource.homePath
        const fallbackPath =
          args.accountRestart && !transcriptPath
            ? join(oldHome, relative(sessionSource.homePath, sessionSource.transcriptPath))
            : undefined
        if (args.accountRestart && !posixRestart) {
          if (automaticSwitching && isHomeBlocked(targetHome)) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          const threadIds = threadIdsOf(sessionSource.transcriptPath)
          const originalDirs = await resolveWriterLockDirs(originalHomes, false).catch(() => [])
          // A missing lock alone cannot distinguish an exited writer from a client without locks,
          // except on a fallback PTY whose prior stop already proved writer locks are active.
          const preStopAnswer =
            originalDirs.length === 0
              ? undefined
              : await probeWindowsCodexThreadWriter(originalDirs, threadIds, 'check')
          if (
            preStopAnswer !== 'held' &&
            !(args.accountRestart.allowIdlePreStopCheck && preStopAnswer === 'idle')
          ) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          const destinationHomes = [sessionSource.homePath, targetHome]
          if (!(await resolveWriterLockDirs(destinationHomes, true).catch(() => null))) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          await args.accountRestart.stop(fallbackPath)
          // The existing probe watchdog bounds the wait after the PTY stop.
          const writerDirs = await resolveWriterLockDirs(
            [...originalHomes, ...destinationHomes],
            false
          ).catch(() => [])
          if (
            writerDirs.length === 0 ||
            (await probeWindowsCodexThreadWriter(writerDirs, threadIds, 'wait')) !== 'idle'
          ) {
            if (automaticSwitching) {
              if (isHomeBlocked(oldHome)) {
                throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
              }
              requireEligibleAutomaticAccount = true
            }
            // The old PTY is already stopped: resume in its eligible original account home instead of stranding the pane.
            keptOldAccount = true
            await prepareCodexPinnedLaunchHome(oldHome, systemHomePath)
            return oldHome
          }
        }
        if (automaticSwitching && args.accountRestart?.pinDestination && !posixRestart) {
          requireEligibleAutomaticAccount = true
        } else if (effectiveUseSelectedAccount && automaticSwitching) {
          const resolved = await resolveEligibleSelectedCodexTarget({
            sourceHome: sessionSource.homePath,
            transcriptPath: sessionSource.transcriptPath,
            systemHomePath,
            canAdvance: !args.accountRestart || Boolean(posixRestart),
            getSettings: deps.getSettings,
            resolveSelectedHome: () =>
              runtimeHome.resolveSelectedHostAccountCodexHomePathForResume(),
            systemResume,
            observations: usage,
            advanceBlockedSelection: deps.advanceBlockedSelection,
            now
          })
          ;({ selectedAccountCodexHome, targetHome } = resolved)
          expectedSelectedAccountId = posixRestart ? undefined : resolved.owner
          requireEligibleAutomaticAccount = true
        }
        if (posixRestart) {
          const current = runtimeHome.resolveSelectedHostAccountCodexHomePathForResume()
          if (current !== selectedAccountCodexHome) {
            throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
          }
          await posixRestart.stop(
            fallbackPath,
            () => automaticSwitching && (!originalHomes.length || isHomeBlocked(oldHome))
          )
        }
        let migrated = { useRealCodexHome: false }
        try {
          migrated = await prepareLegacySharedCodexSessionResume(
            {
              agent: 'codex',
              executionHostId: 'local',
              filePath: sessionSource.transcriptPath,
              codexHome: sessionSource.homePath
            },
            {
              isHostSystemDefaultRealHomeSelected: () =>
                runtimeHome.isHostSystemDefaultRealHomeSelected(),
              systemCodexHomePath: systemHomePath,
              leaveSwapToAccountRestart: effectiveUseSelectedAccount
            }
          )
        } catch (error) {
          // A credential-read refusal must never fall back to the old account.
          if (error instanceof ManagedCodexHomeTemporarilyUnavailableError) {
            throw error
          }
          // Failed migration can still resume from the verified origin home.
          console.warn(
            '[codex-session-resume] Legacy rollout migration failed; using origin home:',
            error
          )
        }
        if (effectiveUseSelectedAccount) {
          requireCrossHomeSharing = assertCrossHomeSharingAllowed(
            sessionSource.homePath,
            targetHome,
            deps.getSettings()
          )
        }
        const resumeHome = effectiveUseSelectedAccount
          ? await prepareCodexAccountRestartResumeWithBases({
              sourceHome: sessionSource.homePath,
              transcriptPath: sessionSource.transcriptPath,
              targetHome,
              systemCodexHomePath: systemHomePath
            })
          : migrated.useRealCodexHome
            ? systemHomePath
            : sessionSource.homePath
        if (!effectiveUseSelectedAccount && automaticSwitching) {
          if (isHomeBlocked(resumeHome)) {
            throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
          }
          requireEligibleAutomaticAccount = true
        }
        await prepareCodexPinnedLaunchHome(resumeHome, systemHomePath)
        if (requireEligibleAutomaticAccount || requireCrossHomeSharing) {
          assertAutomaticOwnerEligible(resumeHome)
        }
        return resumeHome
      }
    }
    let preparation = await prepareCodexSessionResume(resume)
    // Codex can still require the original account path after sharing stops.
    if (preparation.outcome === 'fresh' && systemPath && transcriptPath) {
      if (savedHome) {
        const restored = await restoreAccountRollout(
          savedHome,
          transcriptPath,
          systemHomePath,
          systemPath,
          sharingEnabled
        )
        if (restored === 'missing') {
          systemPath = undefined
        }
        if (restored === 'restored') {
          preparation = await prepareCodexSessionResume(resume)
          if (preparation.outcome === 'fresh') {
            throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
          }
        }
      }
      if (!savedHome && !automaticSwitching && !args.useSelectedAccount) {
        throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      }
    }
    if (preparation.outcome === 'fresh') {
      // Try the shared copy only after provenance has checked compressed and archived rollouts.
      if (systemPath && systemPath !== transcriptPath) {
        return prepareCodexSessionResumeForLaunch(
          { ...args, providerSession: { ...args.providerSession, transcriptPath: systemPath } },
          true
        )
      }
      if (
        automaticSwitching &&
        args.useSelectedAccount === true &&
        (preparation.claimedCodexProvenance || !transcriptPath)
      ) {
        throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
      }
      return preparation
    }
    return {
      ...preparation,
      ...(keptOldAccount ? { windowsRestartKeptOldAccount: true } : {}),
      ...(requireEligibleAutomaticAccount || requireCrossHomeSharing
        ? { validateDispatch: assertAutomaticOwnerEligible }
        : {}),
      reconcileSharedRuntimeAuth:
        normalizeRuntimePathForComparison(preparation.codexHomePath) ===
        normalizeRuntimePathForComparison(getOrcaManagedCodexHomePath())
    }
  }

  return { prepareCodexSessionResumeForLaunch, prepareCodexPinnedLaunchHome }
}
