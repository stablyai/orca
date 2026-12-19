import process from 'node:process'
import { profileStateAccessMachineIdentity } from '../../persistence/profile-state/access/profile-state-access-identity'
import { readOrcadProcessIncarnation } from './orcad-process-start-time'
import { OrcadInstanceLockError } from './orcad-data-root-privacy'
import { orcadCloneMachineHint, orcadPeerIsLiveCloneMachine } from './orcad-lock-clone-machine'
import {
  orcadStaleLockReclaimCommand,
  type OrcadReclaimHintRuntime
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stale-lock-reclaim'

/** Same-boot Linux PIDs in another PID namespace are invisible locally; never treat absence as exit. */
export function isSameBootForeignLinuxPidNamespace(
  holder: OrcadPeerMachine,
  self: OrcadPeerMachine,
  platform: NodeJS.Platform = process.platform
): boolean {
  return (
    platform === 'linux' &&
    Boolean(
      holder.bootId &&
      self.bootId &&
      holder.bootId === self.bootId &&
      holder.linuxPidNs &&
      holder.linuxPidNs !== self.linuxPidNs
    )
  )
}

/** Match machine identity, then legacy boot identity; identity-less records require local-only storage. */
export function orcadLockHolderLocality(
  holder: OrcadPeerMachine,
  self: OrcadPeerMachine,
  dataRootIsOnLocalDisk: () => boolean,
  platform: NodeJS.Platform = process.platform
): 'local' | 'foreign' | 'unknown' {
  if (
    holder.machineIdentity &&
    self.machineIdentity &&
    holder.machineIdentity !== self.machineIdentity
  ) {
    return 'foreign'
  }
  if (isSameBootForeignLinuxPidNamespace(holder, self, platform)) {
    return 'unknown'
  }
  if (holder.machineIdentity && self.machineIdentity) {
    return orcadPeerIsLiveCloneMachine(holder, self, dataRootIsOnLocalDisk, platform)
      ? 'unknown'
      : 'local'
  }
  if (holder.bootId && holder.bootId === self.bootId) {
    return 'local'
  }
  return dataRootIsOnLocalDisk() ? 'local' : 'unknown'
}

export type OrcadPeerMachine = {
  machineIdentity?: string
  bootId?: string
  linuxPidNs?: string
  /** Latest of the record's own timestamp and its heartbeat mtime. */
  writtenAtMs?: number
  bootStartedAtMs?: number
  nowMs?: number
}

export function currentOrcadPeerMachine(
  overrides: {
    machineIdentity?: () => string | null
    bootId?: () => string | null
    linuxPidNs?: () => string | null
  } = {}
): OrcadPeerMachine {
  const machineIdentity = (overrides.machineIdentity ?? profileStateAccessMachineIdentity)()
  const incarnation =
    overrides.bootId && overrides.linuxPidNs ? null : readOrcadProcessIncarnation(process.pid)
  const bootId = overrides.bootId ? overrides.bootId() : (incarnation?.bootId ?? null)
  const linuxPidNs = overrides.linuxPidNs
    ? overrides.linuxPidNs()
    : (incarnation?.linuxPidNs ?? null)
  return {
    ...(machineIdentity ? { machineIdentity } : {}),
    ...(bootId ? { bootId } : {}),
    ...(linuxPidNs ? { linuxPidNs } : {})
  }
}

/** PIDs require a provable machine and boot match; unknown peers are never assumed exited. */
export function orcadPeerPidIsJudgeableHere(
  peer: OrcadPeerMachine,
  self: OrcadPeerMachine,
  dataRootIsOnLocalDisk: () => boolean
): boolean {
  if (peer.bootId && self.bootId && peer.bootId !== self.bootId) {
    return false
  }
  return orcadLockHolderLocality(peer, self, dataRootIsOnLocalDisk) === 'local'
}

export function orcadLockHolderUnverifiableError(lock: {
  holder: string
  foreign: boolean
  /** The holder runs on another machine that reports this machine-id. */
  cloneMachine?: { role: 'orcad' | 'desktop' }
  dataRoot: string
  lockPath: string
  /** Managed hosts may lack launchers on PATH, so name this runtime/entry in reclaim hints. */
  hintRuntime: OrcadReclaimHintRuntime | null
}): OrcadInstanceLockError {
  const command = orcadStaleLockReclaimCommand(lock.dataRoot, lock.hintRuntime)
  const reclaim =
    process.platform === 'linux'
      ? `run \`${command}\` on the machine it ran on to check and clear it, or `
      : ''
  const cloneHint = lock.cloneMachine ? ` ${orcadCloneMachineHint(lock.cloneMachine.role)}` : ''
  return new OrcadInstanceLockError(
    'orcad_instance_lock_holder_unverifiable',
    `${lock.holder} holds the data root ${lock.dataRoot}${lock.foreign || lock.cloneMachine ? ' from another machine' : ''}. ` +
      'Quibo cannot check from here whether it is still running, because this data root may be ' +
      `shared with other machines. Stop it there. If it is not running anywhere, ${reclaim}` +
      `delete ${lock.lockPath} once you are sure.${cloneHint}`
  )
}
