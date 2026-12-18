import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { topodStandaloneExecutable } from '../../../shared/remote-runtime/topod-distribution/topod-standalone-executable'
import { pinnedNodeRuntimeAsset } from '../../../shared/node-runtime/node-runtime-pin'
import { ensureRemoteTopodNodeRuntime } from './topod-remote-node-runtime'
import { recordedRemoteNodeRuntimeProbeCommand } from './topod-remote-node-runtime-recorded-probe'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import type { TopodHostTransport } from './topod-host-transport'
import { TOPOD_INSTALL_MODEL, TOPOD_STANDALONE_INSTALL_MODEL } from './remote-install-model'
import type { InstallLockWait } from './remote-install-lock'
import { INSTALL_LOCK_FENCE_EXIT_CODE } from './remote-install-lock-holder-commands'
import { LOCAL_INSTALL_OWNER_PREFIX } from './remote-install-local-gate'
import type { InstallLockHolder } from './remote-install-lock-holder'
import { holdInstallLock } from './topod-wsl-install-lock'
import { TOPOD_FENCE_OWNER_FILENAME } from '../activation/topod-activation-fence-scope'
import { forgetHeldTopodFence, rememberHeldTopodFence } from '../activation/topod-held-fence-tokens'
import { exitedOwnLockProof } from '../activation/topod-exited-own-lock'
import { topodWindowsBaseDir } from './topod-remote-windows-node'
import {
  TopodInstallHolderLostError,
  TopodInstallTakenOverError,
  publishRemoteTopodInstall
} from './topod-remote-stage-install'
import {
  acquireInstallLockOrReuse,
  checkCachedSlotReuseBeforeLock,
  checkCompleteSlotReuseBeforeLock,
  releaseInstallLockAfterAttempt,
  sweepLockedReusedSlotInstall,
  type InstallTopodBundleOptions
} from './topod-remote-stage-reuse'
export { TopodInstallHolderLostError, TopodInstallTakenOverError }
import {
  fenceLocalInstall,
  publishLocalTopodInstall,
  referenceLocalNodeRuntime
} from './topod-local-install'
import { combineInstallSignals } from './remote-install-transport'
import { isRemoteInstallComplete } from './remote-versioned-install'

export async function installTopodBundle(
  options: InstallTopodBundleOptions,
  fullVersion: string,
  remoteDir: string
): Promise<'uploaded' | 'reused'> {
  const cleanupConn = options.conn.cleanupTransport
  const operationSignal = combineInstallSignals(options.conn.operationSignal, options.signal)
  const isStandaloneSlot = await access(
    join(options.localTopodDir, topodStandaloneExecutable(options.target))
  ).then(
    () => true,
    () => false
  )
  const cachedReuse = await checkCachedSlotReuseBeforeLock(
    options,
    remoteDir,
    isStandaloneSlot,
    operationSignal
  )
  if (cachedReuse === 'reused') {
    return 'reused'
  }
  let reuseOnlySweep = cachedReuse === 'sweep-only'
  const localNodeDigest =
    cleanupConn && !isStandaloneSlot
      ? (options.expectedNodeSha256 ?? pinnedNodeRuntimeAsset(options.target).executableSha256)
      : undefined
  const ensureNode = () =>
    ensureRemoteTopodNodeRuntime({
      conn: options.conn,
      host: options.host,
      slotDir: remoteDir,
      target: options.target,
      archivePath: options.nodeRuntimeArchive,
      offlineArchivePath: options.nodeRuntimeOfflineArchivePath,
      hostConnectTimeoutSeconds: options.nodeRuntimeHostConnectTimeoutSeconds,
      bundledNodeExecutablePath: options.bundledNodeExecutablePath,
      expectedNodeSha256: options.expectedNodeSha256,
      expectedNodeVersion: options.expectedNodeVersion,
      signal: operationSignal,
      ...(options.recordedNodeRuntimeProbe && !options.expectedNodeSha256
        ? { posixProbeCommand: recordedRemoteNodeRuntimeProbeCommand }
        : {})
    })
  let nodeEnsured = false
  if (!reuseOnlySweep && !isStandaloneSlot && !localNodeDigest) {
    // Existing Node slot bytes are unusable without their referenced runtime.
    await ensureNode()
    nodeEnsured = true
  }
  const slotModel = isStandaloneSlot ? TOPOD_STANDALONE_INSTALL_MODEL : TOPOD_INSTALL_MODEL
  const requiredArtifacts = options.requiredArtifacts
  const installModel = requiredArtifacts
    ? { ...slotModel, requiredArtifacts: () => [...requiredArtifacts] }
    : {
        ...slotModel,
        requiredArtifacts: (host) => slotModel.requiredArtifacts(host, options.target)
      }
  if (!reuseOnlySweep && !localNodeDigest) {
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
  const owner = { fileName: TOPOD_FENCE_OWNER_FILENAME, token }
  rememberHeldTopodFence(token)
  let waited = false
  const lockOptions = {
    signal: operationSignal,
    owner,
    // SFTP uploads and chmod leave no host workload after this client exits.
    exitedOwner: exitedOwnLockProof(options, {
      baseDir: topodWindowsBaseDir(options.host, remoteDir),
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
      : {})
  }
  // A lost remote acquisition reply can still leave a lock with our token.
  let preserveInstallLock = !cleanupConn
  let holder: InstallLockHolder | null = null
  let conn: TopodHostTransport = options.conn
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
    }
    if (localNodeDigest) {
      await referenceLocalNodeRuntime({
        conn: options.conn,
        ownerConn: conn,
        host: options.host,
        slot: remoteDir,
        source: options.localTopodDir,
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
      await isRemoteInstallComplete(conn, installModel, remoteDir, options.host, {
        signal
      })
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
      await publishLocalTopodInstall({
        conn,
        host: options.host,
        source: options.localTopodDir,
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
    await publishRemoteTopodInstall({
      conn,
      host: options.host,
      localTopodDir: options.localTopodDir,
      remoteDir,
      target: options.target,
      installModel,
      fullVersion,
      owner,
      isStandaloneSlot,
      skipExecutableChmod: options.skipExecutableChmod,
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
      throw new TopodInstallTakenOverError(error)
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
      throw new TopodInstallHolderLostError(error)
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
        forgetHeldTopodFence(token)
      }
    } finally {
      // A lock left behind is reclaimable once its last fenced command ends.
      holder?.release()
    }
  }
}
