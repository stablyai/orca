// One neutral rule choosing between the user's own agent CLI and Orca's managed copy,
// plus the shared stat-fingerprinted `--version` cache for host binaries.

import { stat } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { savedAgyMinimum } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { parseAntigravityCliVersion } from '../antigravity/antigravity-cli-version'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { captureLoginShellEnvironment } from '../shell-environment/login-shell-environment'
import {
  installedManagedAgentCommand,
  managedAgentCli,
  managedAgentCommand,
  requestManagedAgentCopy,
  type ManagedAgentCliId
} from './managed-agent-cli-registry'

const MAX_CACHED_HOST_VERSIONS = 16
const AGY_MIN_UNIFIED_SESSION_VERSION = '1.5.30'
// Keyed by runner so production `runProcess` shares one bounded cache while test mocks stay isolated.
const cachedHostVersionsByRunner = new WeakMap<typeof runProcess, Map<string, string>>()

type ManagedAgentCliChoiceInput = {
  agent: ManagedAgentCliId
  ownCommand: string | null
  minimumVersion: string
  stayOwnBelowVersion?: string
  readVersion: (program: string) => Promise<string | null>
  dataDirectory?: string | null
  loginShellCaptured?: boolean
  countUse?: boolean
  wantManagedCopy?: boolean
}

type ManagedAgentCliChoice = {
  command: string | null
  source: 'own' | 'managed' | null
  ownCommand: string | null
  ownVersion: string | null
  olderOwnPresent: boolean
  mayMarkPrivateLoginReady: boolean
  wantsManagedCopy: boolean
}

const NONE_CHOICE: ManagedAgentCliChoice = {
  command: null,
  source: null,
  ownCommand: null,
  ownVersion: null,
  olderOwnPresent: false,
  mayMarkPrivateLoginReady: false,
  wantsManagedCopy: false
}

/** Skip repeat `--version` spawns while the host binary stat fingerprint is unchanged,
 *  remembering both new-enough and too-old versions in the one shared cache. */
export async function readCachedHostCliVersion(
  program: string,
  cacheKey: typeof runProcess,
  probeVersion: () => Promise<string | null>
): Promise<string | null> {
  const info = await stat(program).catch(() => null)
  const key = info?.isFile()
    ? `${program}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    : null
  const cache = cachedHostVersionsByRunner.get(cacheKey)
  if (key !== null && cache?.has(key)) {
    return cache.get(key)!
  }
  const version = await probeVersion()
  if (version && key !== null) {
    const next = cache ?? new Map<string, string>()
    cachedHostVersionsByRunner.set(cacheKey, next)
    if (next.size >= MAX_CACHED_HOST_VERSIONS) {
      next.delete(next.keys().next().value!)
    }
    next.set(key, version)
  }
  return version
}

function readHostAgyVersion(
  program: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  runCommand = runProcess,
  cacheKey = runCommand,
  signal?: AbortSignal
): Promise<string | null> {
  const probeEnv: NodeJS.ProcessEnv = {
    ...env,
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    ...BACKGROUND_PROBE_NO_INSTALL_ENV
  }
  if (platform === 'win32') {
    for (const k of Object.keys(probeEnv)) {
      if (
        k !== 'AGY_CLI_DISABLE_AUTO_UPDATE' &&
        k.toUpperCase() === 'AGY_CLI_DISABLE_AUTO_UPDATE'
      ) {
        delete probeEnv[k]
      }
    }
  }
  return readCachedHostCliVersion(program, cacheKey, async () => {
    const run = await runCommand({
      program,
      args: ['--version'],
      env: probeEnv,
      timeoutMs: 5_000,
      maxOutputBytes: 512 * 1024,
      terminationBarrier: true,
      signal
    }).catch(() => null)
    return run && run.code === 0 && !run.timedOut && !run.signal
      ? parseAntigravityCliVersion(run.stdout, run.stderr)
      : null
  })
}

/** Chooses between the user's own CLI and Orca's managed copy. Paths inside Orca's own folder
 *  never count as the user's own; unreadable own versions keep the user's own. */
export async function chooseManagedAgentCli(
  input: ManagedAgentCliChoiceInput
): Promise<ManagedAgentCliChoice> {
  const { agent, minimumVersion, stayOwnBelowVersion } = input
  const managed = installedManagedAgentCommand(agent)
  let own = input.ownCommand && input.ownCommand !== managed ? input.ownCommand : null
  if (own) {
    try {
      const root = managedAgentCli(agent).runtime.root(
        input.dataDirectory ?? getProfileUserDataPath()
      )
      if (isPathInsideOrEqual(root, own)) {
        own = null
      }
    } catch {}
  }
  if (!own) {
    if (!managed) {
      return NONE_CHOICE
    }
    if (input.countUse) {
      managedAgentCommand(agent)
    }
    // "No own CLI" counts for readiness marks only when the login shell's PATH was actually read.
    const mayMarkPrivateLoginReady =
      input.loginShellCaptured ??
      (await captureLoginShellEnvironment({ cachedOnly: true })).status !== 'fallback'
    return { ...NONE_CHOICE, command: managed, source: 'managed', mayMarkPrivateLoginReady }
  }
  // Without an installed copy and outside a chat start that can request one, own always wins.
  if (!managed && !input.wantManagedCopy) {
    return {
      ...NONE_CHOICE,
      command: own,
      source: 'own',
      ownCommand: own,
      mayMarkPrivateLoginReady: true
    }
  }
  const ownVersion = await input.readVersion(own)
  if (ownVersion === null || hasReachedAppVersion(ownVersion, minimumVersion)) {
    return {
      ...NONE_CHOICE,
      command: own,
      source: 'own',
      ownCommand: own,
      ownVersion,
      mayMarkPrivateLoginReady: ownVersion !== null
    }
  }
  if (stayOwnBelowVersion && !hasReachedAppVersion(ownVersion, stayOwnBelowVersion)) {
    return {
      ...NONE_CHOICE,
      command: own,
      source: 'own',
      ownCommand: own,
      ownVersion,
      olderOwnPresent: true
    }
  }
  if (managed) {
    if (input.countUse) {
      managedAgentCommand(agent)
    }
    return {
      ...NONE_CHOICE,
      command: managed,
      source: 'managed',
      ownCommand: own,
      ownVersion,
      olderOwnPresent: true
    }
  }
  if (input.wantManagedCopy) {
    requestManagedAgentCopy(agent)
  }
  return {
    ...NONE_CHOICE,
    command: own,
    source: 'own',
    ownCommand: own,
    ownVersion,
    olderOwnPresent: true,
    wantsManagedCopy: true
  }
}

/** Choose between the host's own agy and Orca's managed copy using the shared version cache. */
export function chooseAntigravityHostProgram(
  input: Omit<
    ManagedAgentCliChoiceInput,
    'agent' | 'minimumVersion' | 'stayOwnBelowVersion' | 'readVersion'
  > & {
    env: NodeJS.ProcessEnv
    platform?: NodeJS.Platform
    runCommand?: typeof runProcess
    cacheKey?: typeof runProcess
    signal?: AbortSignal
  }
): Promise<ManagedAgentCliChoice> {
  const platform = input.platform ?? process.platform
  return chooseManagedAgentCli({
    ...input,
    agent: 'antigravity',
    minimumVersion: savedAgyMinimum(platform),
    stayOwnBelowVersion: AGY_MIN_UNIFIED_SESSION_VERSION,
    readVersion: (p) =>
      readHostAgyVersion(p, input.env, platform, input.runCommand, input.cacheKey, input.signal)
  })
}
