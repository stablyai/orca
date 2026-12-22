import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  CODEX_PROFILE_HOME_BINDING_ENV,
  codexCommandArgs,
  codexProfileFileName,
  codexProfileInvalidMessage,
  codexProfileMissingMessage,
  codexProfilesInArgs,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import {
  isPosixSetupAgentSequenceLaunchCommand,
  matchesSetupAgentGate,
  resolveSetupAgentSequenceLaunchCommand,
  SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  listWslAgentProfiles,
  resolveWslCodexHomePath
} from '../../../agent-profiles/list-wsl-agent-profiles'
import { guestCodexHomePath } from '../../../wsl/orcad/wsl-orcad-account-env'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV } from './codex-profile-fork-check'

/** Verify an explicit Codex profile against the guest home a WSL launch actually uses. */
export async function verifyWslCodexProfileLaunch(args: {
  target: CodexAccountSelectionTarget
  launchCommand: string | undefined
  selectedCodexHomePath: string | null
  env: Record<string, string> | undefined
}): Promise<Record<string, string> | undefined> {
  const { target, launchCommand, selectedCodexHomePath, env } = args
  const command = resolveSetupAgentSequenceLaunchCommand(env ?? {}, launchCommand)
  const missingSequence =
    isPosixSetupAgentSequenceLaunchCommand(launchCommand) &&
    !env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim()
  if (
    missingSequence ||
    env?.[CODEX_PROFILE_HOME_BINDING_ENV] !== undefined ||
    env?.[CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV] !== undefined
  ) {
    throw new Error(
      missingSequence
        ? 'Orca cannot verify the Codex profile after setup without the startup command.'
        : 'Orca cannot verify the Codex profile on this WSL host. A missing profile could use the default provider. Start without a profile or run Codex directly on that host.'
    )
  }
  const sequenced = Boolean(env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim())
  if (sequenced && !matchesSetupAgentGate(env!, launchCommand)) {
    throw new Error(
      'Orca cannot verify the Codex profile on WSL after setup. Restart setup with the current Orca version.'
    )
  }
  const parsedHome = selectedCodexHomePath ? parseWslPath(selectedCodexHomePath) : null
  const distro = target.wslDistro?.trim() || parsedHome?.distro || undefined
  const guestHome =
    selectedCodexHomePath && distro ? guestCodexHomePath(selectedCodexHomePath, distro) : null
  const envOverride = env?.CODEX_HOME?.trim() || undefined
  if (envOverride && !envOverride.startsWith('/')) {
    throw new Error(
      'Orca cannot verify the Codex profile because CODEX_HOME is not an absolute path in the WSL guest. Set CODEX_HOME to an absolute guest path or run Codex directly.'
    )
  }
  const inheritedHome = guestHome ?? envOverride ?? null
  const checks: { profile: string; home: string | null }[] = []
  const seen = new Set<string>()
  const readHome = (override: string | null | undefined): string | null => {
    if (override === null) {
      throw new Error(
        'Orca cannot verify the Codex profile because the shell determines its home. Set CODEX_HOME to an absolute path or run Codex directly.'
      )
    }
    if (override === '') {
      return null
    }
    if (override === undefined) {
      return inheritedHome
    }
    if (!override.startsWith('/')) {
      throw new Error(
        'Orca cannot verify the Codex profile because CODEX_HOME is not an absolute path in the WSL guest. Set CODEX_HOME to an absolute guest path or run Codex directly.'
      )
    }
    return override
  }
  for (const line of new Set([command, launchCommand])) {
    if (!line) {
      continue
    }
    for (const codex of codexCommandArgs(line, 'posix')) {
      const profiles = codexProfilesInArgs(codex.args)
      if (!profiles.length) {
        continue
      }
      const invalid = profiles.find((profile) => !isCodexProfileName(profile))
      if (invalid !== undefined) {
        throw new Error(codexProfileInvalidMessage(invalid))
      }
      const home = readHome(codex.codexHome)
      for (const profile of profiles) {
        const key = `${home ?? ''}\0${profile}`
        if (!seen.has(key)) {
          seen.add(key)
          checks.push({ profile, home })
        }
      }
    }
  }
  if (!checks.length) {
    return env
  }
  if (sequenced) {
    const recheck: Record<string, string> = {}
    let index = 0
    for (const { profile, home } of checks) {
      const resolvedHome = home ?? (await resolveWslCodexHomePath({ distro }))
      if (!resolvedHome) {
        throw new Error(
          'Orca cannot verify the Codex profile because the WSL guest Codex home could not be resolved.'
        )
      }
      recheck[`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_${index}`] =
        `${resolvedHome.replace(/\/+$/, '')}/${codexProfileFileName(profile)}`
      recheck[`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_SOURCE_${index}`] = ''
      index++
    }
    return { ...env, ...recheck }
  }
  const byHome = new Map<string | null, string[]>()
  for (const { profile, home } of checks) {
    const profiles = byHome.get(home) ?? []
    profiles.push(profile)
    byHome.set(home, profiles)
  }
  for (const [home, profiles] of byHome) {
    const available = await listWslAgentProfiles({ distro }, 'codex', {
      codexHome: home ?? undefined
    })
    for (const profile of profiles) {
      if (!available.includes(profile)) {
        throw new Error(
          codexProfileMissingMessage(
            profile,
            `WSL ${distro ?? 'default'}:${home ?? '$HOME/.codex'}/${codexProfileFileName(profile)}`
          )
        )
      }
    }
  }
  return env
}
