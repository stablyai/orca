// Retain journal and fence until one serving slot is proven; release removes both, while only recovery may take retained state over.
import { randomUUID } from 'node:crypto'
import {
  execOrcadRemote,
  readOrcadRemote,
  withoutAbortSignal,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import {
  acquireInstallLock,
  RemoteInstallLockBusyError
} from '../install/install-lock/remote-install-lock'
import {
  isLinuxSshLockHost,
  startSshInstallLockHolder,
  type InstallLockHolder
} from '../install/install-lock/remote-install-lock-holder'
import {
  orphanInstallLockCommand,
  probeInstallLockExistsCommand
} from '../install/install-lock/remote-install-lock-commands'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { errorMessage } from '#shared/errors/error-message'
import {
  ORCAD_FENCE_OWNER_FILENAME,
  posixOrcadFenceOwnedTest,
  runWithOrcadFence,
  type OrcadFence
} from './orcad-activation-fence-scope'
import { orcadRemoteBaseDir, orcadWindowsHomeOpCommand } from '../install/orcad-remote-windows-node'
import { forgetHeldOrcadFence, rememberHeldOrcadFence } from './orcad-held-fence-tokens'
import { exitedOwnLockProof } from './orcad-exited-own-lock'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import {
  orcadActivationFenceLockDir,
  orcadActivationTransactionPath,
  orcadActivationTransactionRoot
} from './orcad-activation-transaction'
import {
  readOrcadActivationTransaction,
  writeOrcadActivationTransaction
} from './orcad-activation-transaction-store'
import {
  clearOrcadActivationFailure,
  noteOrcadActivationFailure
} from './orcad-activation-failure-note'

const ORCAD_ACTIVATION_MAX_READINESS_TIMEOUT_MS = 5 * 60_000

export type OrcadActivationLockOptions = OrcadRemoteExecTarget & { remoteHome: string }

export type OrcadActivationLockControl = {
  /** Retain on throw once a journal describes possibly changed host state. */
  retainOnError(): void
  /** Retain on success too when serving-slot ownership remains unproven. */
  retain(): void
  /** Release even on later throw once the recorded slot is proven restored. */
  recovered(): void
}

/** Bound readiness below the stale-lock window so live waiters do not look abandoned. */
export function resolveOrcadActivationReadinessTimeout(
  configured: number | undefined,
  fallback: number
): number {
  const timeout = configured ?? fallback
  if (
    !Number.isSafeInteger(timeout) ||
    timeout <= 0 ||
    timeout > ORCAD_ACTIVATION_MAX_READINESS_TIMEOUT_MS
  ) {
    throw new Error(
      `orcad readiness timeout must be an integer from 1 to ${ORCAD_ACTIVATION_MAX_READINESS_TIMEOUT_MS}ms`
    )
  }
  return timeout
}

// Tolerate brief concurrent work without stalling the lifecycle queue for a full stale window.
const ORCAD_ACTIVATION_FENCE_WAIT_MS = 5_000

/** Report held after a brief wait; token identifies this generation for subsequent recovery proof. */
export async function withOrcadActivationLock<T>(
  options: OrcadActivationLockOptions,
  run: (control: OrcadActivationLockControl) => Promise<T>,
  held: () => T | Promise<T>,
  token: string = randomUUID()
): Promise<T> {
  const lockRoot = orcadActivationTransactionRoot(options.host, options.remoteHome)
  rememberHeldOrcadFence(token)
  try {
    await acquireInstallLock(options.conn, lockRoot, options.host, {
      signal: options.signal,
      relayGcClaim: false,
      // Unresolved state ownership cannot become safe through age alone.
      allowStaleTakeover: false,
      waitTimeoutMs: ORCAD_ACTIVATION_FENCE_WAIT_MS,
      owner: { fileName: ORCAD_FENCE_OWNER_FILENAME, token }
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      forgetHeldOrcadFence(token)
      return await held()
    }
    throw error
  }
  let fence = activationFence(options, token)
  let holder: InstallLockHolder | null = null
  let retainOnError = false
  let retain = false
  try {
    ;({ fence, holder } = await startActivationHolder(options, fence))
    const result = await runWithOrcadFence(fence, () =>
      run({
        retainOnError: () => {
          retainOnError = true
        },
        retain: () => {
          retain = true
        },
        recovered: () => {
          retainOnError = false
        }
      })
    )
    await (retain ? orphanRetainedFence(options, fence) : releaseActivationFence(options, fence))
    // This run settled; an older failure no longer explains a busy fence.
    clearOrcadActivationFailure(options)
    return result
  } catch (error) {
    // A fence this leaves behind reads as busy until it ages; recovery names this cause then.
    noteOrcadActivationFailure(options, error)
    // Unconfirmed host work may still mutate state, so do not age its fence.
    if (!isUnconfirmedSshCommandTermination(error)) {
      await (
        retainOnError
          ? orphanRetainedFence(options, fence)
          : // Released: a fence still busy later is another run's, which this failure doesn't explain.
            releaseActivationFence(options, fence).then(() => clearOrcadActivationFailure(options))
      ).catch((releaseError: unknown) => {
        console.warn(
          `[orcad] Failed to release activation lock after an error: ${errorMessage(releaseError)}`
        )
      })
    }
    throw error
  } finally {
    holder?.release()
  }
}

/** Recover stale, previous-boot or proven exited-own fences; a fresh live owner remains busy. */
export async function withStaleOrcadActivationRecoveryLock<T>(
  options: OrcadActivationLockOptions,
  run: (control: Pick<OrcadActivationLockControl, 'retain'>) => Promise<T>,
  /** Without `byAge`, only a holder proven gone loses the fence. */
  { byAge = true }: { byAge?: boolean } = {}
): Promise<T> {
  const lockRoot = orcadActivationTransactionRoot(options.host, options.remoteHome)
  const token = randomUUID()
  rememberHeldOrcadFence(token)
  // Takeover replaces the token so the predecessor can neither act nor release.
  await acquireInstallLock(options.conn, lockRoot, options.host, {
    signal: options.signal,
    relayGcClaim: false,
    allowStaleTakeover: byAge,
    waitTimeoutMs: 0,
    probeExitedHolder: isLinuxSshLockHost(options.conn, options.host),
    waitToConfirmExitedHolder: true,
    owner: { fileName: ORCAD_FENCE_OWNER_FILENAME, token },
    exitedOwner: exitedOwnLockProof(options, {
      baseDir: orcadRemoteBaseDir(options.host, options.remoteHome),
      guardsStateMutation: true
    })
  }).catch((error: unknown) => {
    if (error instanceof RemoteInstallLockBusyError) {
      forgetHeldOrcadFence(token)
    }
    throw error
  })
  let fence = activationFence(options, token)
  let holder: InstallLockHolder | null = null
  let retain = false
  let ran = false
  try {
    ;({ fence, holder } = await startActivationHolder(options, fence))
    const result = await runWithOrcadFence(fence, async () => {
      await adoptInterruptedJournal(options)
      return run({ retain: () => (retain = true) })
    })
    ran = true
    await (retain ? orphanRetainedFence(options, fence) : releaseActivationFence(options, fence))
    return result
  } catch (error) {
    // Failed recovery retains ownership fencing until one serving slot is proven.
    if (!ran && !isUnconfirmedSshCommandTermination(error)) {
      await orphanRetainedFence(options, fence).catch(() => undefined)
    }
    throw error
  } finally {
    holder?.release()
  }
}

async function startActivationHolder(options: OrcadActivationLockOptions, fence: OrcadFence) {
  const holder = await startSshInstallLockHolder(options, fence.lockDir, {
    fileName: ORCAD_FENCE_OWNER_FILENAME,
    token: fence.token
  })
  return { fence: holder ? { ...fence, flockBacked: true } : fence, holder }
}

/** Adopt the journal into this generation so release recognizes it as owned. */
async function adoptInterruptedJournal(options: OrcadActivationLockOptions): Promise<void> {
  const journal = await readOrcadActivationTransaction(options).catch(() => null)
  if (journal) {
    await writeOrcadActivationTransaction(options, journal)
  }
}

function activationFence(options: OrcadActivationLockOptions, token: string): OrcadFence {
  return { lockDir: orcadActivationFenceLockDir(options.host, options.remoteHome), token }
}

/** Age retained, finished work for immediate recovery; token guards prevent aging a successor's fence. */
async function orphanRetainedFence(
  options: OrcadActivationLockOptions,
  fence: OrcadFence
): Promise<void> {
  try {
    await runWithOrcadFence(fence, () =>
      execOrcadRemote(
        activationCleanupTarget(options),
        orphanInstallLockCommand(options.host, fence.lockDir)
      )
    )
    forgetHeldOrcadFence(fence.token)
  } catch (error) {
    // Failed orphan marking keeps the fence held until its normal stale window expires.
    console.warn(
      `[orcad] Could not mark a retained activation fence as ownerless: ${String(error)}`
    )
  }
}

/** Failed probes throw; unreadable must never mean unfenced. */
export async function orcadActivationFenceExists(
  options: OrcadActivationLockOptions
): Promise<boolean> {
  const lockDir = orcadActivationFenceLockDir(options.host, options.remoteHome)
  const answer = (
    await readOrcadRemote(options, probeInstallLockExistsCommand(options.host, lockDir))
  ).trim()
  if (answer !== 'LOCKED' && answer !== 'OPEN') {
    throw new Error('The activation fence probe returned no verifiable answer.')
  }
  return answer === 'LOCKED'
}

export function releaseOrcadActivationFence(
  options: OrcadActivationLockOptions,
  token: string
): Promise<void> {
  return releaseActivationFence(options, activationFence(options, token))
}

/** Remove only this generation: journal first, then rename the owned lock aside before deletion. */
async function releaseActivationFence(
  options: OrcadActivationLockOptions,
  fence: OrcadFence
): Promise<void> {
  const lockRoot = orcadActivationTransactionRoot(options.host, options.remoteHome)
  const journal = orcadActivationTransactionPath(options.host, options.remoteHome)
  // Cancellation must not prevent releasing a fence already proven unnecessary.
  const target = activationCleanupTarget(options)
  const command = isWindowsRemoteHost(options.host)
    ? orcadWindowsHomeOpCommand(options.host, options.remoteHome, 'fence-release', [
        fence.lockDir,
        journal,
        fence.token
      ])
    : posixReleaseFenceCommand(fence, journal, lockRoot)
  const answer = (await execOrcadRemote(target, command)).trim()
  forgetHeldOrcadFence(fence.token)
  if (answer.endsWith('SUPERSEDED')) {
    console.warn('[orcad] A newer run had taken this activation fence over; it was left in place.')
  }
}

function activationCleanupTarget(options: OrcadActivationLockOptions): OrcadActivationLockOptions {
  return { ...withoutAbortSignal(options), conn: options.conn.cleanupTransport ?? options.conn }
}

/** Rename then check ownership, restoring foreign entries so stalled release cannot delete a successor's state. */
function posixReleaseFenceCommand(fence: OrcadFence, journal: string, lockRoot: string): string {
  const lock = quotePosixShell(fence.lockDir)
  const journalPath = quotePosixShell(journal)
  const stamp = quotePosixShell(journalFenceStamp(fence.token))
  return [
    `${posixOrcadFenceOwnedTest(fence)} || { echo SUPERSEDED; exit 0; };`,
    `ja=${journalPath}.release.$$;`,
    `if mv ${journalPath} "$ja" 2>/dev/null; then`,
    `grep -qF ${stamp} "$ja" || mv -n "$ja" ${journalPath} 2>/dev/null; rm -f "$ja"; fi;`,
    `la=${lock}.released.$$;`,
    `if mv ${lock} "$la" 2>/dev/null; then`,
    `if [ "$(cat "$la"/${ORCAD_FENCE_OWNER_FILENAME} 2>/dev/null)" = ${quotePosixShell(fence.token)} ]; then rm -rf "$la";`,
    `else mv -n "$la" ${lock} 2>/dev/null; fi; fi;`,
    `rmdir ${quotePosixShell(lockRoot)} 2>/dev/null; echo RELEASED`
  ].join(' ')
}

function journalFenceStamp(token: string): string {
  return `"fenceToken": ${JSON.stringify(token)}`
}
