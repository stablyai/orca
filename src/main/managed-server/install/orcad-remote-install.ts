import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { orcadStandaloneExecutable } from '#shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { pinnedNodeRuntimeAsset } from '#shared/node-runtime/node-runtime-pin'
import { ensureRemoteOrcadNodeRuntime } from './node-runtime/orcad-remote-node-runtime'
import { recordedRemoteNodeRuntimeProbeCommand } from './node-runtime/orcad-remote-node-runtime-recorded-probe'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadHostTransport } from './orcad-host-transport'
import { ORCAD_INSTALL_MODEL, ORCAD_STANDALONE_INSTALL_MODEL } from './remote-install-model'
import type { InstallLockWait } from './install-lock/remote-install-lock'
import { INSTALL_LOCK_FENCE_EXIT_CODE } from './install-lock/remote-install-lock-holder-commands'
import { LOCAL_INSTALL_OWNER_PREFIX } from './install-lock/remote-install-local-gate'
import {
  isLinuxSshLockHost,
  startSshInstallLockHolder,
  type InstallLockHolder
} from './install-lock/remote-install-lock-holder'
import { holdInstallLock } from './install-lock/orcad-wsl-install-lock'
import { RELAY_INSTALL_LOCK_NAME } from '#shared/remote-runtime/relay/relay-install-lock-name'
import { ORCAD_FENCE_OWNER_FILENAME } from '../activation/orcad-activation-fence-scope'
import { forgetHeldOrcadFence, rememberHeldOrcadFence } from '../activation/orcad-held-fence-tokens'
import { exitedOwnLockProof } from '../activation/orcad-exited-own-lock'
import { orcadWindowsBaseDir } from './orcad-remote-windows-node'
import {
  OrcadInstallHolderLostError,
  OrcadInstallTakenOverError,
  publishRemoteOrcadInstall
} from './upload/orcad-remote-stage-install'
import {
  acquireInstallLockOrReuse,
  checkCachedSlotReuseBeforeLock,
  checkCompleteSlotReuseBeforeLock,
  releaseInstallLockAfterAttempt,
  sweepLockedReusedSlotInstall,
  type InstallOrcadBundleOptions
} from './upload/orcad-remote-stage-reuse'
import {
  fenceLocalInstall,
  publishLocalOrcadInstall,
  referenceLocalNodeRuntime
} from './orcad-local-install'
import { combineInstallSignals } from './remote-install-transport'
import { isRemoteInstallComplete } from './remote-versioned-install'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

export async function installOrcadBundle(
  options: InstallOrcadBundleOptions,
  fullVersion: string,
  remoteDir: string
): Promise<'uploaded' | 'reused'> {
  const cleanupConn = options.conn.cleanupTransport
  const operationSignal = combineInstallSignals(options.conn.operationSignal, options.signal)
  const isStandaloneSlot = await access(
    join(options.localOrcadDir, orcadStandaloneExecutable(options.target))
  ).then(
    () => true,
    () => false
  )
  const cachedReuse = options.replaceInstalled
    ? 'install-both'
    : await checkCachedSlotReuseBeforeLock(options, remoteDir, isStandaloneSlot, operationSignal)
  if (cachedReuse === 'reused') {
    return 'reused'
  }
  let reuseOnlySweep = cachedReuse === 'sweep-only'
  const localNodeDigest =
    cleanupConn && !isStandaloneSlot
      ? (options.expectedNodeSha256 ?? pinnedNodeRuntimeAsset(options.target).executableSha256)
      : undefined
  const ensureNode = () =>
    ensureRemoteOrcadNodeRuntime({
      conn: options.conn,
      host: options.host,
      slotDir: remoteDir,
      target: options.target,
      archivePath: options.nodeRuntimeArchive,
      onHostNodeDownloadEnd: options.onHostNodeDownloadEnd,
      offlineArchivePath: options.nodeRuntimeOfflineArchivePath,
      hostConnectTimeoutSeconds: options.nodeRuntimeHostConnectTimeoutSeconds,
      bundledNodeExecutablePath: options.bundledNodeExecutablePath,
      expectedNodeSha256: options.expectedNodeSha256,
      expectedNodeVersion: options.expectedNodeVersion,
      keepPresentNode: options.keepPresentNode,
      startFence: options.startFence,
      signal: operationSignal,
      ...(options.recordedNodeRuntimeProbe && !options.expectedNodeSha256
        ? { posixProbeCommand: recordedRemoteNodeRuntimeProbeCommand }
        : {})
    })
  let nodeEnsured = cachedReuse === 'install-slot'
  if (!nodeEnsured && !reuseOnlySweep && !isStandaloneSlot && !localNodeDigest) {
    // Existing Node slot bytes are unusable without their referenced runtime.
    await ensureNode()
    nodeEnsured = true
  }
  const slotModel = isStandaloneSlot ? ORCAD_STANDALONE_INSTALL_MODEL : ORCAD_INSTALL_MODEL
  const requiredArtifacts = options.requiredArtifacts
  const installModel = requiredArtifacts
    ? { ...slotModel, requiredArtifacts: () => [...requiredArtifacts] }
    : {
        ...slotModel,
        requiredArtifacts: (host: RemoteHostPlatform) =>
          slotModel.requiredArtifacts(host, options.target)
      }
  if (cachedReuse === 'unknown' && !localNodeDigest) {
    const preLockReuse = await checkCompleteSlotReuseBeforeLock({
      conn: options.conn,
      host: options.host,
      remoteDir,
      installModel,
      isLocalSlot: Boolean(cleanupConn),
      signal: operationSignal
    })
    if (preLockReuse === 'reused') {
      return 'reused'
    }
    reuseOnlySweep = preLockReuse === 'sweep-only'
  }
  // Persist the token so a relaunch can prove ownership of an interrupted upload lock.
  const token = `${cleanupConn ? LOCAL_INSTALL_OWNER_PREFIX : ''}${randomUUID()}`
  const owner = { fileName: ORCAD_FENCE_OWNER_FILENAME, token }
  rememberHeldOrcadFence(token)
  let waited = false
  const lockOptions = {
    signal: operationSignal,
    owner,
    // SFTP uploads and chmod leave no host workload after this client exits.
    exitedOwner: exitedOwnLockProof(options, {
      baseDir: orcadWindowsBaseDir(options.host, remoteDir),
      guardsStateMutation: false
    }),
    // SSH keeps its bounded wait: a slow live upload elsewhere never refreshes the lock's age.
    ...(options.localWslHost
      ? {
          probeExitedHolder: true,
          waitThroughStaleTakeover: true,
          onWait: (wait: InstallLockWait) => {
            waited = true
            options.onInstallLockWait?.(wait)
          }
        }
      : { probeExitedHolder: isLinuxSshLockHost(options.conn, options.host) })
  }
  // A lost remote acquisition reply can still leave a lock with our token.
  let preserveInstallLock = !cleanupConn
  let holder: InstallLockHolder | null = null
  let conn: OrcadHostTransport = options.conn
  let signal = operationSignal
  let releaseGate: string | undefined
  let holderLost: AbortSignal | undefined
  let takenOver = false
  let promotionStarted = false
  let remotePosixStaged = false
  try {
    const localFence = cleanupConn
      ? await fenceLocalInstall(conn, options.host, remoteDir, owner, signal)
      : undefined
    const acquired = await acquireInstallLockOrReuse({
      conn,
      probeConn: options.conn,
      remoteDir,
      host: options.host,
      installModel,
      lockOptions,
      reuseOnlySweep,
      signal: operationSignal,
      onLockState: (preserve) => {
        preserveInstallLock = preserve && !cleanupConn
      }
    })
    if (acquired === 'reused') {
      return 'reused'
    }
    reuseOnlySweep = acquired === 'acquired-for-sweep'
    if (waited) {
      options.onInstallLockWait?.(null)
    }
    conn = localFence ?? conn
    const held = localFence ? null : await holdInstallLock(options, remoteDir, owner)
    if (held) {
      ;({ holder, conn, signal, releaseGate, holderLost } = held)
    } else if (!localFence) {
      holder = await startSshInstallLockHolder(
        { conn: options.conn, host: options.host, signal: operationSignal },
        joinRemotePath(options.host, remoteDir, RELAY_INSTALL_LOCK_NAME),
        owner
      )
    }
    if (localNodeDigest) {
      await referenceLocalNodeRuntime({
        conn: options.conn,
        ownerConn: conn,
        host: options.host,
        slot: remoteDir,
        source: options.localOrcadDir,
        target: options.target,
        sha256: localNodeDigest,
        requireSourceMarker: options.expectedNodeSha256 !== undefined,
        token,
        model: installModel,
        signal
      })
      await ensureNode()
    }
    // A sibling may have completed deployment while this client waited for the lock.
    if (
      !options.replaceInstalled &&
      (await isRemoteInstallComplete(conn, installModel, remoteDir, options.host, {
        signal
      }))
    ) {
      remotePosixStaged = !localFence && options.host.os !== 'win32'
      await sweepLockedReusedSlotInstall(
        localFence ? options.conn : conn,
        options.host,
        remoteDir,
        installModel.installCompleteFilename,
        Boolean(localFence),
        owner,
        signal
      )
      return 'reused'
    }
    // Slot is incomplete under the lock; ensure Node runtime if the cached-slot fast path skipped it before publishing.
    reuseOnlySweep = false
    if (!nodeEnsured && !isStandaloneSlot && !localNodeDigest) {
      await ensureNode()
      nodeEnsured = true
    }
    if (localFence) {
      await publishLocalOrcadInstall({
        conn,
        host: options.host,
        source: options.localOrcadDir,
        slot: remoteDir,
        target: options.target,
        model: installModel,
        version: fullVersion,
        standalone: isStandaloneSlot,
        skipExecutableChmod: options.skipExecutableChmod,
        pinnedNodeSha256: localNodeDigest,
        signal
      })
      return 'uploaded'
    }
    remotePosixStaged = options.host.os !== 'win32'
    await publishRemoteOrcadInstall({
      conn,
      host: options.host,
      localOrcadDir: options.localOrcadDir,
      packed: options.packed,
      remoteDir,
      target: options.target,
      installModel,
      fullVersion,
      owner,
      isStandaloneSlot,
      skipExecutableChmod: options.skipExecutableChmod,
      startFence: options.startFence,
      onPromotionStart: () => {
        promotionStarted = true
      },
      signal
    })
    return 'uploaded'
  } catch (error) {
    preserveInstallLock ||= isUnconfirmedSshCommandTermination(error)
    if (
      (releaseGate !== undefined || cleanupConn !== undefined || remotePosixStaged) &&
      isSshCommandExitError(error) &&
      error.exitCode === INSTALL_LOCK_FENCE_EXIT_CODE
    ) {
      takenOver = true
      throw new OrcadInstallTakenOverError(error)
    }
    if (
      reuseOnlySweep &&
      !options.signal?.aborted &&
      !isUnconfirmedSshCommandTermination(error) &&
      (await isRemoteInstallComplete(options.conn, installModel, remoteDir, options.host, {
        signal: operationSignal
      }).catch(() => false))
    ) {
      return 'reused'
    }
    // Transports replace an abort's reason with a generic cancel; name the real one, but keep a
    // more specific failure (such as the distro being terminated).
    if (
      holderLost?.aborted &&
      !options.signal?.aborted &&
      (error === holderLost.reason || (error instanceof Error && error.name === 'AbortError'))
    ) {
      throw new OrcadInstallHolderLostError(error)
    }
    throw error
  } finally {
    try {
      if (
        await releaseInstallLockAfterAttempt({
          conn: options.conn,
          cleanupConn,
          remoteDir,
          host: options.host,
          owner,
          releaseGate,
          holder,
          takenOver,
          preserveInstallLock,
          promotionStarted
        })
      ) {
        forgetHeldOrcadFence(token)
      }
    } finally {
      // A lock left behind is reclaimable once its last fenced command ends.
      holder?.release()
    }
  }
}
