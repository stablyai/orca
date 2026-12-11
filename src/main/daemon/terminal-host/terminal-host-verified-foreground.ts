import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '../../../shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '../../../shared/shell/launch/local-windows-terminal-runtime'
import type { ProcessTableRow } from '../../../shared/process-observation/tables/process-table-snapshot'
import {
  resolveVerifiedPosixForegroundAgent,
  resolveVerifiedWindowsForegroundAgent
} from '../../providers/foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import type { Session } from '../sessions/session'

export function foregroundNeedsExecutableVerification(foregroundProcess: string | null): boolean {
  if (!foregroundProcess) {
    return false
  }
  return (
    requiresVerifiedForegroundAgent(recognizeAgentProcess(foregroundProcess)?.agent) ||
    isAgentForegroundWrapperProcess(foregroundProcess)
  )
}

export async function resolveTerminalHostVerifiedWindowsForeground(
  session: Session,
  foregroundProcess: string | null,
  fresh: boolean
): Promise<TuiAgent | null | undefined> {
  if (!foregroundNeedsExecutableVerification(foregroundProcess)) {
    return undefined
  }
  if (session.wslDistro || isWslShellName(session.shellPath)) {
    return null
  }
  try {
    const rows = fresh ? await readWindowsProcessTableFresh() : await readWindowsProcessTable()
    return await resolveVerifiedWindowsForegroundAgent(rows, session.pid)
  } catch {
    return null
  }
}

export async function resolveTerminalHostVerifiedPosixForeground(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  foregroundProcess: string | null
): Promise<TuiAgent | null | undefined> {
  const verified = await resolveVerifiedPosixForegroundAgent(rows, rootPid)
  if (verified) {
    return verified
  }
  return foregroundNeedsExecutableVerification(foregroundProcess) ? null : undefined
}
