/** The host's own memory of which runtime its server may use, so every client and supervisor agrees. */
import {
  emptyOrcadRuntimeFallbackState,
  mayMoveOrcadToBun,
  ORCAD_RUNTIME_FALLBACK_FILENAME,
  orcadRuntimePairOf,
  orcadSlotToRun,
  parseOrcadRuntimeFallbackState,
  recordOrcadBunFailure,
  withOrcadRuntimePair,
  type OrcadBunFailure,
  type OrcadRuntimeFallbackState,
  type OrcadRuntimePair
} from '../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import {
  readBoundedOrcadRemoteRecord,
  writeAtomicOrcadRemoteRecord
} from '../install/orcad-remote-record-file'
import type { OrcadRemoteExecTarget } from '../install/orcad-remote-runtime-control'
import { canPairBunServer } from '../host-state/bun-server-host-support'
import { withNodeFallbackVersion, type OrcadActivationRecord } from './orcad-activation-record'
import {
  readOrcadActivationRecordStrict,
  writeOrcadActivationRecord
} from './orcad-activation-record-store'

/** How the bounded reader reports a file it will not return. */
const UNREADABLE_RECORD_EXIT = 65
const MAX_STATE_BYTES = 64 * 1024

type FallbackTarget = OrcadRemoteExecTarget & { remoteHome: string }

function statePath(target: FallbackTarget): string {
  return joinRemotePath(
    target.host,
    target.remoteHome,
    RELAY_REMOTE_DIR,
    ORCAD_RUNTIME_FALLBACK_FILENAME
  )
}

/** Null when the file is damaged or newer than this build; absent means Bun never ran here. POSIX hosts only. */
export async function readOrcadRuntimeFallbackState(
  target: FallbackTarget
): Promise<OrcadRuntimeFallbackState | null> {
  if (!canPairBunServer(target.host)) {
    return emptyOrcadRuntimeFallbackState()
  }
  let read
  try {
    read = await readBoundedOrcadRemoteRecord(target, statePath(target), MAX_STATE_BYTES)
  } catch (error) {
    // Only the host's own refusal, such as an oversized file, says the record itself is unusable.
    if (isSshCommandExitError(error) && error.exitCode === UNREADABLE_RECORD_EXIT) {
      return null
    }
    throw error
  }
  return read.state === 'absent'
    ? emptyOrcadRuntimeFallbackState()
    : parseOrcadRuntimeFallbackState(read.raw)
}

function writeState(target: FallbackTarget, state: OrcadRuntimeFallbackState): Promise<void> {
  return writeAtomicOrcadRemoteRecord(
    target,
    statePath(target),
    `${JSON.stringify(state, null, 2)}\n`
  )
}

/** Under the activation fence, once the Node slot passed its load check here. False when this host must stay off that Bun. */
export async function recordOrcadRuntimePair(
  target: FallbackTarget,
  pair: OrcadRuntimePair
): Promise<boolean> {
  const record = await readOrcadActivationRecordStrict(target)
  const state = await readOrcadRuntimeFallbackState(target)
  // Read again here: another desktop may have seen this Bun fail while the slots were uploading.
  if (!state || !mayMoveOrcadToBun(state, pair)) {
    return false
  }
  await writeState(target, withOrcadRuntimePair(state, pair, [record.active, record.previous]))
  return true
}

/** Under the activation fence, before a desktop with Bun off moves the host to Node. */
export async function noteOrcadLeavesBun(target: FallbackTarget, bun: string): Promise<void> {
  const state = await readOrcadRuntimeFallbackState(target)
  if (state && state.left !== bun) {
    await writeState(target, { ...state, left: bun })
  }
}

/** Returns the state to act on even when it could not be saved: a full disk must not keep a broken build. */
export async function noteOrcadBunFailure(
  target: FallbackTarget,
  bun: string,
  failure: OrcadBunFailure,
  onUnsaved: (error: unknown) => void,
  /** What this run could not save earlier, so its crashes still add up on a full disk. */
  unsaved: Pick<OrcadRuntimeFallbackState, 'crashes' | 'failed'> | null = null,
  now = Date.now()
): Promise<{ state: OrcadRuntimeFallbackState; leavesBun: boolean } | null> {
  const read = await readOrcadRuntimeFallbackState(target)
  const before =
    read && unsaved ? { ...read, crashes: unsaved.crashes, failed: unsaved.failed } : read
  if (!before || !orcadRuntimePairOf(before, bun)) {
    return null
  }
  const state = recordOrcadBunFailure(before, bun, failure, now)
  if (state !== before) {
    await writeState(target, state).catch(onUnsaved)
  }
  return { state, leavesBun: state.failed !== before.failed }
}

/** Under the activation fence, with the Bun server proven stopped. Null when this slot is not to be replaced. */
export async function moveOrcadRecordToNode(
  target: FallbackTarget,
  state: OrcadRuntimeFallbackState,
  bun: string,
  now = new Date()
): Promise<OrcadActivationRecord | null> {
  const record = await readOrcadActivationRecordStrict(target)
  const node = orcadSlotToRun(state, bun)
  if (record.active !== bun || node === bun) {
    return null
  }
  const moved = withNodeFallbackVersion(record, node, now)
  await writeOrcadActivationRecord(target, moved)
  return moved
}

/**
 * Slots the record cannot name: the Node partner a failing Bun server needs at once, and the Bun server
 * installed beside the serving Node one, which would otherwise be uploaded again. Null keeps every slot.
 */
export async function orcadRuntimePartnerPins(
  target: FallbackTarget,
  record: Pick<OrcadActivationRecord, 'active' | 'previous'>
): Promise<string[] | null> {
  const state = await readOrcadRuntimeFallbackState(target)
  return (
    state?.pairs.flatMap((pair) =>
      pair.bun === record.active || pair.bun === record.previous
        ? [pair.node]
        : pair.node === record.active && mayMoveOrcadToBun(state, pair)
          ? [pair.bun]
          : []
    ) ?? null
  )
}
