/** Where a WSL connect differs once its distro may run Orca's server on Bun; the choice itself is SSH's. */
import type { OrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { readOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record-store'
import type { OrcadSlotOptions } from '../../managed-server/activation/orcad-recovery-slot'
import type { OrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import {
  deployOrcad,
  type OrcadDeployResult
} from '../../managed-server/install/orcad-remote-deploy'
import { wakeAlreadyActiveOrcad } from '../../managed-server/lifecycle/orcad-already-active-wake'
import {
  deployOrcadForHost,
  installedFormOfOrcad
} from '../../managed-server/lifecycle/orcad-bun-deploy'
import { orcadForConnect } from '../../managed-server/lifecycle/orcad-bun-offer'
import { noteLeavesBun } from '../../managed-server/lifecycle/updates/orcad-managed-auto-update'
import { getManagedOrcadCrashLoopBrake } from '../../managed-server/lifecycle/orcad-managed-crash-loop'
import { leaveSilentBunServer } from '../../managed-server/lifecycle/orcad-managed-serving'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'

export type WslOrcadRuntimeChoice = {
  /** The Node server this app bundles. */
  bundled: string
  /** What this connect should leave running. */
  version: string
  /** Same Orca version on the other runtime: its terminals carry over, so they are no reason to wait. */
  switchesRuntime: boolean
  leavesBun?: string
}

const unanswered = new Set<string>()
/** A move to Bun that failed is not tried again before the next app start. */
const failedMoves = new Set<string>()

/** Its process runs but its bridge got no answer; the next connect asks a Bun server in the distro itself. */
export function noteUnansweredWslServer(distro: string): void {
  unanswered.add(wslDistroHolderKey(distro))
}

/** The record to go on with, after a Bun server that stopped answering made way for its Node one. */
export async function leaveUnansweredWslBunServer(
  slot: OrcadSlotOptions,
  distro: string,
  record: OrcadActivationRecord
): Promise<OrcadActivationRecord> {
  return unanswered.delete(wslDistroHolderKey(distro)) && (await leaveSilentBunServer(slot, distro))
    ? readOrcadActivationRecord(slot)
    : record
}

export async function chooseWslOrcadRuntime(
  context: OrcadRemoteContext<WslOrcadHostTarget>,
  bundled: string
): Promise<WslOrcadRuntimeChoice> {
  const record = context.activationRecord
  const installed = await installedFormOfOrcad(context, record, bundled)
  const { version, ...change } = await orcadForConnect(context, record, bundled, installed)
  return change.switchesRuntime && !change.leavesBun && failedMoves.has(context.target.id)
    ? { bundled, version: bundled, switchesRuntime: false }
    : { bundled, version: version ?? bundled, ...change }
}

/** Anything that keeps the distro off Bun leaves the connect as if Bun had not been offered. */
export async function deployWslOrcadRuntime(
  input: Parameters<typeof deployOrcadForHost>[0],
  { bundled, version, switchesRuntime, leavesBun }: WslOrcadRuntimeChoice
): Promise<OrcadDeployResult> {
  if (!switchesRuntime) {
    return deployOrcad(input)
  }
  const forced = { ...input, force: input.force ?? ('live-terminals' as const) }
  if (leavesBun) {
    await noteLeavesBun(input, leavesBun)
    return deployOrcad(forced)
  }
  const node = {
    ...input,
    preRead: undefined,
    admitRecord: (record: OrcadActivationRecord, candidate: string): string | null =>
      record.active === bundled
        ? (input.admitRecord?.(record, candidate) ?? null)
        : 'This host’s server changed while Orca was connecting.'
  }
  try {
    const { result } = await deployOrcadForHost({
      ...node,
      force: forced.force,
      sameVersionFencedByCaller: undefined
    })
    if (result.outcome !== 'installed-not-activated') {
      return result
    }
    console.warn(`[wsl-orcad] Kept the Node server instead of ${version}: ${result.reason}`)
  } catch (error) {
    if (input.signal?.aborted) {
      throw error
    }
    failedMoves.add(input.conn.getTarget().id)
    console.warn(`[wsl-orcad] Could not move to the Bun server ${version}:`, error)
  }
  return deployOrcad(node)
}

/**
 * For a distro already on this app version's Bun server, where nothing is left to install: starts it
 * if it stopped, or its Node partner once it kept failing. Null for any other connect.
 */
export async function wakeWslBunServer(
  slot: OrcadSlotOptions,
  { id, label }: WslOrcadHostTarget,
  { bundled, version }: WslOrcadRuntimeChoice,
  active: string | null
): Promise<{ deployed: OrcadDeployResult; woken: true } | null> {
  if (version === bundled || active !== version) {
    return null
  }
  const brake = getManagedOrcadCrashLoopBrake()
  if (brake.engaged(id)) {
    // It only counts here: WSL's own retry ladder decides when restarts end.
    brake.forget(id)
  }
  await wakeAlreadyActiveOrcad(slot, { environmentId: id, hostLabel: label })
  const running = (await readOrcadActivationRecord(slot)).active ?? version
  return { deployed: { outcome: 'already-active', fullVersion: running }, woken: true }
}
