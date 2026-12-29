import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { preflightProfileStateRuntime } from '../../persistence/profile-state/startup/profile-state-runtime-preflight'
import { hasErrorCode } from '../../../shared/errors/errno-code'
import {
  ORCAD_ARTIFACT_IDENTITY_MESSAGE,
  ORCAD_ARTIFACTS_ALTERED_MESSAGE,
  ORCAD_RECORD_STARTUP_QUALIFICATION_ENV,
  ORCAD_STARTUP_PREFLIGHT_FLAG,
  ORCAD_PROFILE_PREFLIGHT_TIMEOUT_MS,
  parseOrcadProfilePreflight,
  orcadProfilePreflightResponseSchema,
  type OrcadPreflightRuntimeIdentity,
  type OrcadProfilePreflightResponse
} from '../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { readOrcadArtifactIdentity } from '../artifact-slots/orcad-artifact-identity'
import { ORCAD_EXIT_CONFIGURATION } from '../serve-startup/orcad-configuration-exit'
import {
  ORCAD_SERVER_ENTRY_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_CANDIDATE_COMMIT_PROOF } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { orcadNodeRuntimeIdentity } from '../../../shared/remote-runtime/orcad-distribution/orcad-node-runtime-identity'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { deleteEnvKeys } from '../../../shared/runtime/install-sibling-require'
import { runProcess } from '@orca/process-host'
import { preflightOrcadNativeRuntime } from '../native-runtime/orcad-runtime-native-preflight'
import { orcadCompileCacheEnv } from './orcad-compile-cache'
import {
  consumeOrcadStartupQualification,
  discardOrcadStartupQualification,
  isQualifiableOrcadSlot,
  orcadStartupQualificationKey,
  orcadStartupQualificationUnchangedBy,
  recordOrcadStartupQualification
} from './orcad-startup-qualification'
import {
  isRunningAsBundledOrcadRuntime,
  OrcadBundledRuntimeError,
  resolveBundledOrcadSlot
} from './orcad-bundled-runtime'

let pendingQualification: { directory: string; key: string } | null = null
// The last marker write; recording fails open, so it never rejects.
let markerRecording: Promise<void> = Promise.resolve()

/** Qualify packaged startup before touching profile indexes, data-root locks or imports. */
export async function preflightBundledOrcadStartup(): Promise<boolean> {
  const directory = resolveBundledOrcadSlot()
  if (!isRunningAsBundledOrcadRuntime(directory)) {
    return false
  }
  const identity = await readInstalledVersion(directory)
  // Windows' child also proves the process identity table, which depends on host services.
  const key =
    process.platform === 'win32' || !(await isQualifiableOrcadSlot(directory))
      ? null
      : await orcadStartupQualificationKey(directory, identity).catch(() => null)
  if (key && (await consumeOrcadStartupQualification(directory, key))) {
    pendingQualification = { directory, key }
    return true
  }
  try {
    await runStartupPreflightChild(directory, identity)
  } catch (error) {
    if (key) {
      await discardOrcadStartupQualification(directory)
    }
    throw error
  }
  pendingQualification = key ? { directory, key } : null
  return false
}

/** node-pty failed to load at spawn: the next launch must re-probe and report why. */
export async function discardBundledOrcadStartupQualification(): Promise<void> {
  pendingQualification = null
  // A record still renaming its marker into place would recreate it after an earlier unlink.
  await markerRecording
  const directory = resolveBundledOrcadSlot()
  if (process.platform !== 'win32' && (await isQualifiableOrcadSlot(directory))) {
    await discardOrcadStartupQualification(directory)
  }
}

/** A launch whose node-pty probe did not pass must not let the next one skip either probe. */
export function forgetBundledOrcadStartupQualification(): void {
  pendingQualification = null
}

/** The child must run the Node build pinned for this slot's target; an unpackaged entry follows the global pin. */
async function slotNodeRuntimeIdentity(directory: string): Promise<OrcadPreflightRuntimeIdentity> {
  if (isBunCompiledExecutable()) {
    return { runtime: 'bun', runtimeVersion: process.versions.bun ?? process.versions.node }
  }
  let target: string | null = null
  try {
    target = (await readFile(join(directory, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim()
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw error
    }
  }
  return orcadNodeRuntimeIdentity(target ?? undefined)
}

async function runStartupPreflightChild(directory: string, identity: string): Promise<void> {
  const nonce = randomUUID()
  const compiled = isBunCompiledExecutable()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ORCA_BACKGROUND_LAUNCH: '1',
    ...orcadCompileCacheEnv(directory)
  }
  if (compiled) {
    deleteEnvKeys(env, ['BUN_BE_BUN', 'BUN_OPTIONS'])
  }
  // Keep disposable SQLite ownership and native state out of the serving process.
  const result = await runProcess({
    program: process.execPath,
    args: compiled
      ? [ORCAD_STARTUP_PREFLIGHT_FLAG, nonce]
      : [join(directory, ORCAD_SERVER_ENTRY_FILENAME), ORCAD_STARTUP_PREFLIGHT_FLAG, nonce],
    // Reuse the serving runtime code cache for this identical bundle.
    env,
    timeoutMs: ORCAD_PROFILE_PREFLIGHT_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024,
    terminationBarrier: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    const Failure = result.code === ORCAD_EXIT_CONFIGURATION ? OrcadBundledRuntimeError : Error
    throw new Failure(`The bundled Orca runtime failed readiness: ${result.stderr}`)
  }
  try {
    parseOrcadProfilePreflight(
      result.stdout,
      nonce,
      await slotNodeRuntimeIdentity(directory),
      identity
    )
  } catch (cause) {
    throw new OrcadBundledRuntimeError(ORCAD_ARTIFACT_IDENTITY_MESSAGE, { cause })
  }
}

/** Call once readiness is published: only a launch that got there lets the next one skip. */
export async function confirmBundledOrcadStartupQualified(): Promise<void> {
  const qualified = pendingQualification
  pendingQualification = null
  if (qualified) {
    markerRecording = recordOrcadStartupQualification(qualified.directory, qualified.key)
    await markerRecording
  }
}

export async function runOrcadProfilePreflight(
  nonce: string | undefined,
  options: { nativeFeatures?: boolean; servedUserDataPath?: string } = {}
): Promise<void> {
  const checkedNonce = z.string().uuid().parse(nonce)
  const directory = resolveBundledOrcadSlot()
  // Host Node rollback launchers do not serve the bundled slot.
  const bundled = isRunningAsBundledOrcadRuntime(directory)
  const fullCheck = async () => {
    let artifactVersion: string
    try {
      artifactVersion = await readOrcadArtifactIdentity(directory)
    } catch (cause) {
      throw new OrcadBundledRuntimeError(ORCAD_ARTIFACTS_ALTERED_MESSAGE, {
        cause
      })
    }
    const result = await preflightProfileStateRuntime()
    if (bundled) {
      await preflightOrcadNativeRuntime(options)
    }
    return { artifactVersion, result }
  }
  // A stager asks the candidate itself to vouch for the slot it just fully checked.
  const installed =
    options.nativeFeatures === true &&
    process.env[ORCAD_RECORD_STARTUP_QUALIFICATION_ENV] === '1' &&
    process.platform !== 'win32' &&
    (await isQualifiableOrcadSlot(directory)) &&
    bundled
      ? await readInstalledVersion(directory)
      : null
  const { value, key } =
    installed === null
      ? { value: await fullCheck(), key: null }
      : await orcadStartupQualificationUnchangedBy(directory, installed, fullCheck)
  const { artifactVersion, result } = value
  const startupQualified = key !== null && artifactVersion === installed
  if (startupQualified) {
    await recordOrcadStartupQualification(directory, key)
  }
  const runtimeIdentity = isBunCompiledExecutable()
    ? { runtime: 'bun' as const, runtimeVersion: process.versions.bun ?? process.versions.node }
    : { runtime: 'node' as const, runtimeVersion: process.versions.node }
  const servedDaemonProbe =
    options.servedUserDataPath === undefined
      ? null
      : await readServedDaemonProbe(options.servedUserDataPath)
  const response: OrcadProfilePreflightResponse = {
    type: 'orca_profile_state_ready',
    nonce: checkedNonce,
    ...runtimeIdentity,
    artifactVersion,
    ...result,
    ...(servedDaemonProbe === null ? {} : servedDaemonProbe),
    candidateCommit: ORCAD_CANDIDATE_COMMIT_PROOF,
    ...(startupQualified ? { startupQualified } : {})
  }
  console.log(JSON.stringify(response))
}

/** The served data root, never this probe's own, decides which daemons a restart must reach. */
async function readServedDaemonProbe(servedUserDataPath: string): Promise<{
  liveDaemonProtocols: number[] | null
  daemonProtocol?: { protocolVersion: number; previousProtocolVersions: number[] }
}> {
  // A failed probe leaves the crossing unverifiable; it must not fail the candidate itself.
  try {
    // Import lazily: startup preflight loads this module and needs no daemon code.
    const [{ listLiveDaemonProtocols }, { daemonRuntimeDirFor }, protocol] = await Promise.all([
      import('../../daemon/launch/daemon-generation-liveness'),
      import('../../daemon/endpoint/publication/daemon-runtime-dir'),
      import('../../daemon/protocol/daemon-protocol-version')
    ])
    const daemonProtocol = {
      protocolVersion: protocol.PROTOCOL_VERSION,
      previousProtocolVersions: [...protocol.PREVIOUS_DAEMON_PROTOCOL_VERSIONS]
    }
    const liveDaemonProtocols = await listLiveDaemonProtocols(
      daemonRuntimeDirFor(servedUserDataPath),
      [protocol.PROTOCOL_VERSION, ...protocol.PREVIOUS_DAEMON_PROTOCOL_VERSIONS]
    ).catch(() => null)
    return { liveDaemonProtocols, daemonProtocol }
  } catch {
    return { liveDaemonProtocols: null }
  }
}

async function readInstalledVersion(directory: string): Promise<string> {
  try {
    return orcadProfilePreflightResponseSchema.shape.artifactVersion.parse(
      (await readFile(join(directory, ORCAD_VERSION_FILENAME), 'utf8')).trim()
    )
  } catch (cause) {
    throw new OrcadBundledRuntimeError(
      'The installed Orca artifact version is missing or invalid',
      {
        cause
      }
    )
  }
}
