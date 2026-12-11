// A slot qualified once on an unchanged host need not re-run the disposable startup preflight.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import process from 'node:process'
import {
  ORCAD_MANAGED_ACTIVATION_ROOT_ENV,
  ORCAD_STARTUP_QUALIFICATION_DIR_ENV
} from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_REMOTE_DIRNAME } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { ORCAD_NODE_RUNTIME_IDENTITY } from '../../../shared/remote-runtime/orcad-distribution/orcad-node-runtime-identity'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import {
  ORCAD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from '../../managed-server/install/remote-install-model'
import { listOrcadArtifactFilenames } from '../artifact-slots/orcad-artifact-identity'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { canonicalPath } from '../../filesystem/nearest-existing-realpath'
import { detectNativeHostAbi } from '../native-runtime/native-host-abi'

export const ORCAD_STARTUP_QUALIFIED_FILENAME = '.orcad-startup-qualified'
const ARTIFACT_STAT_CONCURRENCY = 16

// Launch environment that changes how Node, its native modules, PTY host selection, or temp files behave.
const ORCAD_STARTUP_QUALIFICATION_ENV = [
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'TMPDIR',
  'ORCA_USE_RUST_PTY_HOST',
  'ORCA_TERMINAL_HOST_BIN'
] as const

function qualificationDirOverride(env: NodeJS.ProcessEnv): string | null {
  const directory = env[ORCAD_STARTUP_QUALIFICATION_DIR_ENV]
  return directory && isAbsolute(directory) ? directory : null
}

function markerPath(directory: string, env: NodeJS.ProcessEnv): string {
  return join(qualificationDirOverride(env) ?? directory, ORCAD_STARTUP_QUALIFIED_FILENAME)
}

/**
 * Only a slot a client materialized and launched as managed (SSH, WSL), one whose launcher names a
 * marker directory, or one a standalone server staged under its own profile, may be qualified; app
 * bundles, base packages and resources stay unwritten, as with the compile cache.
 */
export async function isQualifiableOrcadSlot(
  directory: string,
  env: NodeJS.ProcessEnv = process.env,
  resourcesPath: string | undefined = process.resourcesPath
): Promise<boolean> {
  const userData = env.ORCA_USER_DATA
  // The slot is seen with links resolved while the data root keeps its configured spelling.
  const profileOwned = async (): Promise<boolean> =>
    !!userData &&
    remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).test(basename(directory)) &&
    (await canonicalPath(dirname(directory))) ===
      (await canonicalPath(join(userData, ORCAD_REMOTE_DIRNAME)))
  if (
    !env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV] &&
    !qualificationDirOverride(env) &&
    !(await profileOwned())
  ) {
    return false
  }
  if (!resourcesPath) {
    return true
  }
  const inside = relative(resourcesPath, directory)
  return inside.startsWith('..') || isAbsolute(inside)
}

/**
 * What the preflight's verdict depends on: the slot's code and installed bytes (stat identity,
 * so a replaced or rewritten file re-qualifies), the runtime, and the host's libc and kernel.
 */
export async function orcadStartupQualificationKey(
  directory: string,
  artifactVersion: string,
  env: NodeJS.ProcessEnv = process.env,
  runtime: string = process.execPath
): Promise<string> {
  const filenames = await listOrcadArtifactFilenames(directory)
  // Startup path: overlap the independent stats; hash in listing order so the key is unchanged.
  const stats = await mapWithConcurrency(filenames, ARTIFACT_STAT_CONCURRENCY, (filename) =>
    stat(join(directory, filename))
  )
  const runtimeFile = fileStatSignature(await stat(runtime, { bigint: true }))
  const files = createHash('sha256')
  for (const [index, { size, mtimeMs, ctimeMs, ino }] of stats.entries()) {
    files.update(JSON.stringify([filenames[index], size, mtimeMs, ctimeMs, ino]))
  }
  const launchEnv = createHash('sha256')
    .update(JSON.stringify(ORCAD_STARTUP_QUALIFICATION_ENV.map((name) => env[name] ?? null)))
    .digest('hex')
  const abi = detectNativeHostAbi()
  return JSON.stringify({
    // 3: also binds the runtime file and its flags; 2 added the node-pty probe.
    schema: 3,
    artifactVersion,
    runtime: ORCAD_NODE_RUNTIME_IDENTITY,
    node: process.versions.node,
    // The executable that ran: a slot re-pointed at another Node build must re-qualify.
    execPath: runtime,
    // The same path can be given other bytes, and flags change what the runtime loads.
    runtimeFile,
    execArgv: process.execArgv,
    abi,
    kernel: release(),
    launchEnv,
    files: files.digest('hex')
  })
}

/**
 * True when the last launch with this key reached readiness. The marker is removed here, so a
 * launch that fails or crashes before readiness leaves the next one to re-qualify.
 */
export async function consumeOrcadStartupQualification(
  directory: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  const marker = markerPath(directory, env)
  try {
    if ((await readFile(marker, 'utf8')) !== key) {
      return false
    }
    await unlink(marker)
    return true
  } catch {
    // Unreadable, unparsable or undeletable: qualify as before.
    return false
  }
}

/**
 * Runs a full check and returns the key only when the slot was identical before and after it,
 * so the marker never vouches for bytes the check did not read.
 */
export async function orcadStartupQualificationUnchangedBy<T>(
  directory: string,
  artifactVersion: string,
  check: () => Promise<T>
): Promise<{ value: T; key: string | null }> {
  const key = (): Promise<string | null> =>
    orcadStartupQualificationKey(directory, artifactVersion).catch(() => null)
  const before = await key()
  const value = await check()
  return { value, key: before !== null && before === (await key()) ? before : null }
}

/** A failed preflight voids any marker, including one a concurrent launch is about to rely on. */
export async function discardOrcadStartupQualification(
  directory: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  await unlink(markerPath(directory, env)).catch(() => {})
}

/** Written only after readiness; temp + rename so a torn write never matches. Fails open. */
export async function recordOrcadStartupQualification(
  directory: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const marker = markerPath(directory, env)
  const temporary = `${marker}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(marker), { recursive: true, mode: 0o700 })
    await writeFile(temporary, key, { mode: 0o600 })
    await rename(temporary, marker)
  } catch {
    await unlink(temporary).catch(() => {})
  }
}
