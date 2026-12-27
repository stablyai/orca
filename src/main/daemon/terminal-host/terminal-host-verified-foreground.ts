import { win32 as pathWin32 } from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { RemoteForegroundEvidence } from '#shared/terminal/pty/foreground/foreground-process-evidence'
import {
  resolveVerifiedPosixForegroundAgent,
  resolveVerifiedWindowsForegroundAgent
} from '../../providers/foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import { resolveVerifiedWslForegroundAgent } from '../../providers/foreground/wsl-foreground-agent-identity'
import { readSessionSpawnPaneKey } from './terminal-host-session-listing'
import type { Session } from '../sessions/session'

const MAY_BE_GIT_BASH_LAUNCHER = /(?:^|\\)bin\\bash\.exe$/i

export function isGitBashLauncher(session: Session): boolean {
  return MAY_BE_GIT_BASH_LAUNCHER.test(pathWin32.normalize(session.shellPath ?? ''))
}

export class HostForeground {
  private verified: TuiAgent | null | undefined
  constructor(
    private readonly session: Session,
    private readonly fresh: boolean
  ) {}

  async windows(foregroundProcess: string | null): Promise<void> {
    this.verified = await resolveTerminalHostVerifiedWindowsForeground(
      this.session,
      foregroundProcess,
      this.fresh
    )
  }

  async posix(
    rows: readonly ProcessTableRow[],
    evidence: RemoteForegroundEvidence,
    foregroundProcess: string | null
  ): Promise<void> {
    const posixForeground =
      evidence.verdict === 'live' ? (evidence.processName ?? foregroundProcess) : foregroundProcess
    this.verified = await resolveTerminalHostVerifiedPosixForeground(
      rows,
      this.session.pid,
      posixForeground
    )
  }

  reset(): void {
    this.verified = undefined
  }

  result(): { verifiedForegroundAgent?: TuiAgent | null } {
    return this.verified !== undefined ? { verifiedForegroundAgent: this.verified } : {}
  }
}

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
  const isWslPane = Boolean(session.wslDistro) || isWslShellName(session.shellPath)
  if (isWslPane) {
    const guestForegroundHidden = foregroundProcess === null || isWslShellName(foregroundProcess)
    if (!guestForegroundHidden && !foregroundNeedsExecutableVerification(foregroundProcess)) {
      return undefined
    }
    return resolveVerifiedWslForegroundAgent({
      distro: session.wslDistro,
      paneKey: readSessionSpawnPaneKey(session)
    })
  }
  if (!foregroundNeedsExecutableVerification(foregroundProcess)) {
    return undefined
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
