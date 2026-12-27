import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import {
  paneTerminalFact,
  type RuntimePtyRegistryView
} from '../records/runtime-leaf-record-projection'

/** A pane main owns: its bound terminal, and whether a status says that binding is not live. */
export type MainPaneBinding = {
  ptyId: string | null
  hasStatus: boolean
  manualTitle?: string
  /** A start is in flight: the old binding's absence does not mean the pane's terminal ended. */
  starting: boolean
}

/** Exited needs local-inventory absence or recorded exit proof; any pane status prevents live. */
export function mainPaneVerdict(
  pane: MainPaneBinding,
  host: RuntimePtyRegistryView & {
    /** The local inventory's live terminals; null when it has not answered. */
    inventoryLivePtyIds: ReadonlySet<string> | null
    controllerHasPty: (ptyId: string) => boolean
  }
): PtyLivenessVerdict['status'] {
  // A start in flight: the old binding's end says nothing of the terminal now starting.
  if (pane.starting) {
    return 'unverifiable'
  }
  const verdict = provenAbsent(pane.ptyId, host)
    ? 'exited'
    : (paneTerminalFact(pane.ptyId, host) ?? 'unverifiable')
  return pane.hasStatus && verdict === 'live' ? 'unverifiable' : verdict
}

/** Whether this machine's inventory proves the terminal is not running. */
export function provenAbsent(
  ptyId: string | null,
  host: Pick<Parameters<typeof mainPaneVerdict>[1], 'inventoryLivePtyIds' | 'controllerHasPty'>
): boolean {
  const inventory = host.inventoryLivePtyIds
  if (inventory === null) {
    return false
  }
  // An unbound pane runs nothing; the host answering is all that proves it.
  if (ptyId === null) {
    return true
  }
  // The local inventory cannot speak for an SSH or paired-server terminal.
  return (
    !inventory.has(ptyId) &&
    !isRemoteRuntimePtyId(ptyId) &&
    parseAppSshPtyId(ptyId) === null &&
    !host.controllerHasPty(ptyId)
  )
}
