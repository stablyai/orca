import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import type { AcpHostBackendInput } from '../../../../acp/launch/acp-launch-contract'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { antigravityLaunchSettingsSignature } from '../../../../antigravity/antigravity-host-acp-version'
import type { AgyProbeTarget } from '../../../../antigravity/profiles/agy-isolation-errors'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { hostShellEnvironmentRevision } from '../../../agent-session/environment/structured-agent-shell-environment'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../../../agent-session/launch/structured-agent-launch-support'

export type ResolvedHostAgyLaunch = {
  input: AcpHostBackendInput
  launchSignature: string
  reuseKey: string
  executableIdentity: string | null
}

type SettingsRuntime = {
  requireStore?: () => { getSettings: () => LaunchEnvironmentSettings }
}

function hostAgyReuseKey(
  settings: LaunchEnvironmentSettings,
  shellRevision: number,
  dataDirectory: string
): string {
  return JSON.stringify([
    antigravityLaunchSettingsSignature(settings),
    settings.antigravityChatAuth ?? null,
    settings.nativeChatInheritShellEnvironment ?? null,
    settings.nativeChatShellEnvironmentVariables ?? null,
    shellRevision,
    dataDirectory,
    process.env.PATH ?? process.env.Path ?? '',
    process.env.AGY_ADC_AUTH ?? ''
  ])
}

async function executableIdentity(command: string): Promise<string | null> {
  if (!isAbsolute(command)) {
    return null
  }
  const info = await stat(command, { bigint: true }).catch(() => null)
  return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : null
}

/** Shared host agy discovery matching chat launches and sign-in; bare command when absent. */
export async function resolveHostAgyLaunch(
  runtime: SettingsRuntime,
  options?: { startsProgram?: boolean; cachedOnly?: boolean }
): Promise<ResolvedHostAgyLaunch | null> {
  const store = runtime.requireStore?.()
  if (!store) {
    return null
  }
  const settings = store.getSettings()
  const dataDirectory = getProfileUserDataPath()
  const started = antigravityLaunchSettingsSignature(settings)
  const env = await resolveHostStructuredAgentLaunchEnvironment(
    'antigravity',
    settings,
    options?.cachedOnly
  )
  const shellRevision = hostShellEnvironmentRevision()
  const input = await acpHostBackendInput(
    ANTIGRAVITY_LAUNCH_SPEC,
    env,
    dataDirectory,
    settings,
    options
  )
  if (!input || antigravityLaunchSettingsSignature(store.getSettings()) !== started) {
    return null
  }
  return {
    input,
    launchSignature: started,
    reuseKey: hostAgyReuseKey(settings, shellRevision, dataDirectory),
    executableIdentity: await executableIdentity(input.command)
  }
}

/** Converts a host discovery result into an isolation probe target requiring an absolute binary. */
export function hostAgyProbeTarget(
  input: AcpHostBackendInput | null | undefined,
  signal?: AbortSignal
): AgyProbeTarget {
  if (input?.commandResolutionError) {
    throw input.commandResolutionError
  }
  return {
    command: input?.command ?? '',
    pathEnv: input?.env.PATH ?? input?.env.Path ?? '',
    userHome: input?.homePath,
    hasPrefixArgs: Boolean(input?.prefixArgs?.length),
    requireAbsolute: true,
    signal
  }
}

/** Returns the pre-resolved launch input only when settings, shell revision, and binary still match. */
export async function reusableHostAgyInput(
  runtime: SettingsRuntime,
  preResolved?: ResolvedHostAgyLaunch | null
): Promise<AcpHostBackendInput | null> {
  if (!preResolved?.input.startsProgram || !preResolved.executableIdentity) {
    return null
  }
  const store = runtime.requireStore?.()
  if (!store) {
    return null
  }
  const currentKey = hostAgyReuseKey(
    store.getSettings(),
    hostShellEnvironmentRevision(),
    getProfileUserDataPath()
  )
  if (currentKey !== preResolved.reuseKey) {
    return null
  }
  const identity = await executableIdentity(preResolved.input.command)
  return identity === preResolved.executableIdentity ? preResolved.input : null
}
