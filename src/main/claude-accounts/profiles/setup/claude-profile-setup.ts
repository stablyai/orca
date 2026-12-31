import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkClaudeConfigFolder, claudeConfigFolderProblemMessage } from '../claude-config-folder'
import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { failedConfigSurfaces, shareClaudeProfileHistory } from './claude-profile-history'
import { bindClaudeProfileHistoryStaging } from './claude-profile-history-staging'
import {
  claudeProfileMarkerPath,
  prepareClaudeProfileDirectory,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import { CLAUDE_PROFILE_MEMORY_IMPORT, provisionClaudeProfile } from './claude-profile-provisioning'
import type { ClaudeProfileSettingsWrite } from './claude-profile-settings-digests'
import {
  assertClaudeProfileResumable,
  installClaudeProfileHooks,
  resumeClaudeProfileHooks
} from './claude-profile-hooks'
import {
  restoreClaudeProfileSettings,
  snapshotClaudeProfileSettings
} from './claude-profile-settings-snapshot'
import {
  hasUnreadableClaudeSettings,
  isUneditedProfileCopy,
  mergeSurvivingCopiedFiles,
  readClaudeProfileSourceRecord,
  releaseClaudeProfileSource,
  sameClaudeProfilePath,
  writeClaudeProfileSource
} from './claude-profile-source'
import {
  ClaudeProfileSurfaceError,
  createClaudeProfileReport,
  warnClaudeProfile,
  type ClaudeProfileReport
} from '../claude-profile-report'

/** `refused` means ownership validation failed before any writes. */
export type ClaudeProfileSetupReport = ClaudeProfileReport & {
  outcome: 'refused' | 'prepared'
  /** The profile is usable, but links into a previous folder remain, so its folder switch is unfinished. */
  switchPending?: true
}

const ORCA_COPIES = { 'CLAUDE.md': Buffer.from(CLAUDE_PROFILE_MEMORY_IMPORT) }

/** Run on the execution host; WSL profiles must be set up inside the guest. */
export async function provisionClaudeAccountProfile(args: {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  /** The user's own CLAUDE_CONFIG_DIR; defaults to `~/.claude`. */
  userConfigDir?: string
  /** The folder the user chose for this account; it must exist and replaces `userConfigDir`. */
  accountConfigDir?: string
  /** Runs after settings are copied so hook entries survive; null disables installation. */
  installHooks: ((target: { configDir: string }) => Promise<AgentHookInstallStatus>) | null
  skipManagedHooks?: boolean
  resumeHooksOnly?: boolean
  platform?: NodeJS.Platform
}): Promise<ClaudeProfileSetupReport> {
  const platform = args.platform ?? process.platform
  const report = createClaudeProfileReport()
  const configDir = args.accountConfigDir ?? args.userConfigDir
  const chosenFolderError = async (): Promise<ClaudeProfileSurfaceError | null> => {
    const dir = args.accountConfigDir
    const problem = dir ? await checkClaudeConfigFolder(dir) : null
    return (
      problem &&
      new ClaudeProfileSurfaceError('unreadable', claudeConfigFolderProblemMessage(dir!, problem))
    )
  }
  let markSetUp: () => void
  try {
    if (args.profile.target.runtime === 'wsl' && platform === 'win32') {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'WSL profiles are set up in the guest')
    }
    if (args.resumeHooksOnly) {
      await assertClaudeProfileResumable(args.profile)
    }
    const chosenError = await chosenFolderError()
    if (chosenError) {
      throw chosenError
    }
    markSetUp = prepareClaudeProfileDirectory(args.dataRoot, args.profile, args.userHome, configDir)
  } catch (error) {
    report.surfaces.profile = 'failed'
    warnClaudeProfile(report, 'profile', error)
    return { outcome: 'refused', ...report }
  }
  const home = args.profile.home
  const source = resolveClaudeDefaultHome(args.userHome, configDir)
  if (args.resumeHooksOnly) {
    await resumeClaudeProfileHooks(report, source, home, args.installHooks, args.skipManagedHooks)
    return { outcome: 'prepared', ...report }
  }
  const firstSetup = !existsSync(claudeProfileMarkerPath(args.profile))
  const previousRecord = await readClaudeProfileSourceRecord(home)
  const previous =
    previousRecord?.configDir ?? resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
  const previousCopiedFiles = previousRecord?.copiedFiles ?? {}
  const switching = !sameClaudeProfilePath(previous, source, platform)
  // Refuse a folder switch before tearing down old links if the new folder's settings.json cannot parse.
  if (switching && (await hasUnreadableClaudeSettings(source))) {
    report.surfaces['settings.json'] = 'failed'
    warnClaudeProfile(
      report,
      'settings.json',
      new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
    )
    return { outcome: 'refused', ...report }
  }
  let released = true
  // Release any prior pendingSource first so its path and digests are kept if cleanup fails.
  if (
    previousRecord?.pendingSource &&
    !sameClaudeProfilePath(previousRecord.pendingSource, source, platform)
  ) {
    try {
      released = await releaseClaudeProfileSource(
        home,
        previousRecord.pendingSource,
        source,
        ORCA_COPIES,
        platform,
        previousRecord.pendingCopiedFiles
      )
    } catch (error) {
      released = false
      warnClaudeProfile(report, 'profile', error)
    }
    if (!released && switching) {
      return { outcome: 'refused', ...report }
    }
  }
  // Require durable pendingSource before mutating links so failed or interrupted switches reconcile.
  if (switching) {
    try {
      await writeClaudeProfileSource(home, previous, platform, previousCopiedFiles, { source })
    } catch (error) {
      report.surfaces.profile = 'failed'
      warnClaudeProfile(report, 'profile', error)
      return { outcome: 'refused', ...report }
    }
  }
  const settingsSnapshot = switching ? await snapshotClaudeProfileSettings(home) : null
  try {
    if (switching) {
      released =
        (await releaseClaudeProfileSource(
          home,
          previous,
          source,
          ORCA_COPIES,
          platform,
          previousCopiedFiles
        )) && released
    }
  } catch (error) {
    released = false
    warnClaudeProfile(report, 'profile', error)
  }
  const checkChosenStillPresent = async (): Promise<boolean> => {
    const error = await chosenFolderError()
    if (error) {
      report.surfaces.profile = 'failed'
      warnClaudeProfile(report, 'profile', error)
    }
    return !error
  }
  const previousConfigDir = sameClaudeProfilePath(
    previous,
    resolveClaudeDefaultHome(args.userHome),
    platform
  )
    ? undefined
    : previous
  const copiedFiles: Record<string, string> = {}
  let settingsWrite: ClaudeProfileSettingsWrite | null = null
  let rollingBack = false
  let settingsRestored = true
  // Re-verify an explicit chosen folder after async work so history setup never recreates a deleted one.
  if (!(await checkChosenStillPresent())) {
    if (!switching) {
      return { outcome: 'refused', ...report }
    }
    if (await checkClaudeConfigFolder(previous)) {
      await writeClaudeProfileSource(home, previous, platform, previousCopiedFiles, {
        source
      }).catch(() => {})
      return { outcome: 'refused', ...report }
    }
    rollingBack = true
  }
  // Pass 0 provisions `source`; on a post-teardown switch failure, pass 1 restores `previous`.
  for (let pass = 0; pass < 2; pass++) {
    const passCopies = rollingBack ? {} : copiedFiles
    const passShared = {
      profileHome: home,
      userHome: args.userHome,
      userConfigDir: rollingBack ? previousConfigDir : configDir
    }
    const createRoot = rollingBack ? false : !args.accountConfigDir
    let passOk = rollingBack ? settingsRestored : true
    for (const step of [
      async () => {
        await bindClaudeProfileHistoryStaging({
          profileHome: home,
          fallback: previous,
          destination: rollingBack ? previous : source,
          platform,
          report
        }).catch((error: unknown) => {
          released = false
          throw error
        })
        return shareClaudeProfileHistory({
          ...passShared,
          createDefaultHome: createRoot,
          platform
        })
      },
      () =>
        provisionClaudeProfile({
          ...passShared,
          platform,
          firstSetup: rollingBack ? false : firstSetup,
          skipManagedHooks: args.skipManagedHooks,
          createDefaultHome: createRoot,
          skipSettingsSync: rollingBack && settingsRestored,
          onSettingsWrite: rollingBack
            ? undefined
            : (write) => {
                settingsWrite = write
              },
          copiedFiles: passCopies,
          isPreviousCopy:
            switching && !rollingBack
              ? (name) =>
                  isUneditedProfileCopy(
                    join(home, name),
                    join(previous, name),
                    name === 'CLAUDE.md' ? ORCA_COPIES[name] : undefined,
                    previousCopiedFiles[name]
                  )
              : undefined
        })
    ]) {
      try {
        const part = await step()
        if (!rollingBack) {
          Object.assign(report.surfaces, part.surfaces)
          report.warnings.push(...part.warnings)
        } else if (Object.values(part.surfaces).includes('failed')) {
          passOk = false
        }
      } catch (error) {
        passOk = false
        if (!rollingBack) {
          warnClaudeProfile(report, 'profile', error)
        }
      }
    }
    if (rollingBack) {
      const keptCopies = await mergeSurvivingCopiedFiles(home, previousCopiedFiles, passCopies)
      await writeClaudeProfileSource(
        home,
        previous,
        platform,
        keptCopies,
        passOk ? undefined : { source, copiedFiles }
      ).catch(() => {})
      return { outcome: 'refused', ...report }
    }
    const chosenDisappeared = !(await checkChosenStillPresent())
    const settingsSynced = report.surfaces['settings.json'] !== 'failed'
    if (!chosenDisappeared && (!switching || settingsSynced)) {
      break
    }
    if (!switching) {
      return { outcome: 'refused', ...report }
    }
    settingsRestored = await restoreClaudeProfileSettings(settingsSnapshot, settingsWrite)
    const releasedFailed = await releaseClaudeProfileSource(
      home,
      source,
      previous,
      ORCA_COPIES,
      platform,
      copiedFiles
    ).catch(() => false)
    if (!releasedFailed || (await checkClaudeConfigFolder(previous))) {
      await writeClaudeProfileSource(home, previous, platform, previousCopiedFiles, {
        source,
        copiedFiles
      }).catch(() => {})
      return { outcome: 'refused', ...report }
    }
    rollingBack = true
  }
  await installClaudeProfileHooks(report, home, args.installHooks, args.skipManagedHooks)
  let switched = !switching && !previousRecord?.pendingSource
  try {
    // Leave the old folder recorded until all its links and settings are switched, so the next launch retries.
    const unshared = switched ? [] : failedConfigSurfaces(report)
    const shared = report.surfaces['settings.json'] !== 'failed' && unshared.length === 0
    if (released && shared) {
      const finalCopiedFiles = switching
        ? copiedFiles
        : await mergeSurvivingCopiedFiles(home, previousCopiedFiles, copiedFiles)
      await writeClaudeProfileSource(home, source, platform, finalCopiedFiles)
      switched = true
    } else {
      warnClaudeProfile(report, 'profile', new Error(`Some links into ${previous} remain`))
    }
  } catch (error) {
    warnClaudeProfile(report, 'profile', error)
  }
  // Mark last so interrupted setup is retried before the next launch.
  markSetUp()
  return { outcome: 'prepared', ...report, ...(switched ? {} : { switchPending: true }) }
}
