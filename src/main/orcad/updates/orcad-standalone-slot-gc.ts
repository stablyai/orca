/** Collects a standalone server's unused slots and runtimes. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { ORCAD_NODE_RUNTIME_MARKER_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  ORCAD_REMOTE_DIRNAME,
  orcadPendingActivationPath,
  parseOrcadPendingActivationIntent
} from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { canonicalPath } from '../../filesystem/nearest-existing-realpath'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import {
  listLiveDaemonGenerations,
  type LiveDaemonGeneration
} from '../../daemon/launch/daemon-generation-liveness'
import { readOrcadActivationRecordStrict } from '../../managed-server/activation/orcad-activation-record-store'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { gcOldOrcadVersions } from '../../managed-server/install/cleanup/orcad-remote-gc'
import {
  ORCAD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from '../../managed-server/install/remote-install-model'
import { gcRemoteNodeRuntimeStore } from '../../managed-server/install/cleanup/remote-node-runtime-store-gc'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  emptyOrcadRuntimeFallbackState,
  ORCAD_RUNTIME_FALLBACK_FILENAME,
  orcadRuntimePairOf,
  parseOrcadRuntimeFallbackState
} from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'

/** Every work command must observe the cancel, including on a transport the caller built without it. */
export function cancellableTransport(
  conn: OrcadHostTransport | undefined,
  signal: AbortSignal | undefined
): OrcadHostTransport {
  if (!conn) {
    return createLocalOrcadHostTransport({ signal })
  }
  return signal && conn.operationSignal !== signal
    ? (conn.withOperationSignal?.(signal) ?? conn)
    : conn
}

type SlotOwner = { version: string } | 'unknown' | 'outside'

/** The slot a path lives in; `unknown` is under the slot store but in no slot, `outside` is elsewhere. */
async function slotVersionOwning(path: string, remoteRoot: string): Promise<SlotOwner> {
  const below = relative(remoteRoot, await canonicalPath(path))
  if (below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) {
    return below === '' ? 'unknown' : 'outside'
  }
  const version = remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).exec(below.split(sep)[0])?.[1]
  return version ? { version } : 'unknown'
}

async function readSlotRuntimePins(
  userDataPath: string,
  versions: readonly string[],
  signal: AbortSignal | undefined
): Promise<string[]> {
  const pins = new Set<string>()
  for (const version of versions) {
    signal?.throwIfAborted()
    const slotDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, userDataPath, version, 'posix')
    const sha = await readFile(join(slotDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), {
      encoding: 'utf8',
      signal
    }).catch(() => '')
    signal?.throwIfAborted()
    if (/^[a-f0-9]{64}$/.test(sha.trim())) {
      pins.add(sha.trim())
    }
  }
  return [...pins]
}

/** Slots that live terminal daemons run from, or why one daemon cannot be tied to a slot. */
async function daemonSlotVersions(
  generations: readonly LiveDaemonGeneration[],
  remoteRoot: string,
  signal: AbortSignal | undefined
): Promise<{ versions: string[] } | { unidentified: string }> {
  const versions: string[] = []
  for (const generation of generations) {
    signal?.throwIfAborted()
    // A daemon keeps running the bundle it started from, long after that slot stops being active or previous.
    const owner = generation.entryPath
      ? await slotVersionOwning(generation.entryPath, remoteRoot)
      : 'unknown'
    if (owner === 'unknown') {
      return {
        unidentified: `live terminal daemon v${generation.protocolVersion} runs from an unidentified bundle`
      }
    }
    if (owner !== 'outside') {
      versions.push(owner.version)
    }
  }
  return { versions }
}

async function pendingCandidateVersion(
  userDataPath: string,
  signal: AbortSignal | undefined
): Promise<string | undefined> {
  const raw = await readFile(orcadPendingActivationPath(userDataPath), {
    encoding: 'utf8',
    signal
  }).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
  signal?.throwIfAborted()
  return (raw && parseOrcadPendingActivationIntent(raw)?.candidateVersion) || undefined
}

/** Null when the record exists but cannot be read. */
async function readRuntimeFallbackState(remoteRoot: string, signal: AbortSignal | undefined) {
  const raw = await readFile(join(remoteRoot, ORCAD_RUNTIME_FALLBACK_FILENAME), {
    encoding: 'utf8',
    signal
  }).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ''))
  signal?.throwIfAborted()
  return raw === null ? emptyOrcadRuntimeFallbackState() : parseOrcadRuntimeFallbackState(raw)
}

type StandaloneOrcadGcResult =
  | { state: 'collected' }
  /** Nothing was removed because something live could not be tied to a slot. */
  | { state: 'blocked'; reason: string }

/** The one collector for a standalone profile's slots and runtimes, for staging and after a cutover settles. */
export async function gcStandaloneOrcadSlots(options: {
  userDataPath: string
  host: RemoteHostPlatform
  /** The serving build's root: a slot, or the base package's orcad directory. */
  installRoot: string
  /** Slots no record names yet, such as a staged candidate. */
  keepSlotDirs?: readonly string[]
  /** Cancels the collection; lock and claim release still complete. */
  signal?: AbortSignal
  conn?: OrcadHostTransport
  listDaemonGenerations?: typeof listLiveDaemonGenerations
}): Promise<StandaloneOrcadGcResult> {
  const { userDataPath, host, signal } = options
  signal?.throwIfAborted()
  const conn = cancellableTransport(options.conn, signal)
  const remoteRoot = await canonicalPath(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  const listGenerations = options.listDaemonGenerations ?? listLiveDaemonGenerations
  const blocked = (reason: string): StandaloneOrcadGcResult => ({ state: 'blocked', reason })
  const generations = await listGenerations(daemonRuntimeDirFor(userDataPath), signal)
  if (!generations) {
    return blocked('a terminal daemon generation could not be identified or proven stopped')
  }
  const daemonSlots = await daemonSlotVersions(generations, remoteRoot, signal)
  if ('unidentified' in daemonSlots) {
    return blocked(daemonSlots.unidentified)
  }
  const pinnedVersions = new Set(daemonSlots.versions)
  for (const dir of [options.installRoot, ...(options.keepSlotDirs ?? [])]) {
    signal?.throwIfAborted()
    const owner = await slotVersionOwning(dir, remoteRoot)
    if (owner !== 'unknown' && owner !== 'outside') {
      pinnedVersions.add(owner.version)
    }
  }
  signal?.throwIfAborted()
  let record
  try {
    record = await readOrcadActivationRecordStrict({ conn, host, remoteHome: userDataPath, signal })
    signal?.throwIfAborted()
    const pending = await pendingCandidateVersion(userDataPath, signal)
    if (pending) {
      pinnedVersions.add(pending)
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    signal?.throwIfAborted()
    return blocked(errorMessage(error))
  }
  for (const version of [record.active, record.previous]) {
    if (version) {
      pinnedVersions.add(version)
    }
  }
  const runtimes = await readRuntimeFallbackState(remoteRoot, signal)
  if (!runtimes) {
    return blocked('the server runtime record is unreadable')
  }
  const partners = [...pinnedVersions].flatMap(
    (version) => orcadRuntimePairOf(runtimes, version)?.node ?? []
  )
  const extraPinnedVersions = [...new Set([...pinnedVersions, ...partners])]
  const nodeRuntimePins = await readSlotRuntimePins(userDataPath, extraPinnedVersions, signal)
  await gcOldOrcadVersions({
    conn,
    host,
    remoteHome: userDataPath,
    currentDirAbsPath: options.installRoot,
    userDataDir: userDataPath,
    record,
    extraPinnedVersions,
    nodeRuntimePins,
    removeIncomplete: true,
    signal
  })
  // With no slot left to name a runtime, the store still sweeps what nothing references.
  if (nodeRuntimePins.length === 0) {
    await gcRemoteNodeRuntimeStore(conn, host, userDataPath, { currentPins: [], signal })
  }
  signal?.throwIfAborted()
  return { state: 'collected' }
}
