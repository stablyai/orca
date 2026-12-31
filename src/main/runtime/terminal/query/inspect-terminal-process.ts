import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type {
  TerminalCodexAccount,
  TerminalProcessInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { readCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { selectedAccountForPane } from '../../../codex/configuration/homes/codex-stale-pane-accounts'
import type { TerminalQueriesDeps } from './terminal-queries-contract'

export type TerminalInspectionOptions = {
  expectedIncarnationId?: string
  scanChildProcesses?: boolean
  includeForegroundCommandLines?: boolean
}

/** What runs in a terminal now, as its host says. */
export async function inspectTerminalProcess(
  { records, ptyHost }: Pick<TerminalQueriesDeps, 'records' | 'ptyHost'>,
  handle: string,
  options?: TerminalInspectionOptions
): Promise<TerminalProcessInspection> {
  // Read off the leaf each time: its terminal may be replaced while the host answers.
  const leaf = records.resolveLiveLeafForHandle(handle)
  if (!leaf?.ptyId || !ptyHost.ptyController) {
    throw new Error('terminal_gone')
  }
  if (ptyHost.ptyController.inspectProcess) {
    // Preserve one-argument unfenced calls; providers may use arity to select legacy versus fenced inspection.
    const inspection =
      options === undefined
        ? await ptyHost.ptyController.inspectProcess(leaf.ptyId)
        : await ptyHost.ptyController.inspectProcess(leaf.ptyId, options)
    return namedByHandle(inspection, leaf.ptyId, handle)
  }
  const foregroundProcess = await ptyHost.ptyController.getForegroundProcess(leaf.ptyId)
  const hasChildProcesses = (await ptyHost.ptyController.hasChildProcesses?.(leaf.ptyId)) ?? false
  return { foregroundProcess, hasChildProcesses }
}

/** Null unless this host owns the accounts (a WSL host does not) and recorded one when the terminal started. */
export async function readTerminalCodexAccount(
  { records, host }: Pick<TerminalQueriesDeps, 'records' | 'host'>,
  handle: string,
  inspectedProcess: string | null
): Promise<TerminalCodexAccount | null> {
  if (!host.store || !host.accounts.hostAccountSelection('codex')) {
    return null
  }
  const ptyId = records.resolveLiveLeafForHandle(handle)?.ptyId
  const record = ptyId ? await readCodexPaneAccount(ptyId) : undefined
  // Sleep, wake or a restart may have put another process behind this handle.
  // An unmarked record is a guess, which must not end the window's question.
  return record?.fromLaunchEnv &&
    inspectedProcess !== null &&
    records.getTerminalProcessIncarnation(handle) === inspectedProcess
    ? {
        launchId: record.accountId,
        selectedId: selectedAccountForPane(record, host.store.getSettings())
      }
    : null
}

/** The runtime handle is the request identity on this wire; keep the host-owned PTY id out of the client-facing comparison. */
function namedByHandle(
  inspection: TerminalProcessInspection,
  ptyId: string,
  handle: string
): TerminalProcessInspection {
  const evidence = inspection.foregroundProcessEvidence
  const relayPtyId = parseAppSshPtyId(ptyId)?.relayPtyId
  const belongsToTerminal =
    evidence !== undefined && (evidence.ptyId === ptyId || evidence.ptyId === relayPtyId)
  return belongsToTerminal
    ? { ...inspection, foregroundProcessEvidence: { ...evidence, ptyId: handle } }
    : inspection
}
