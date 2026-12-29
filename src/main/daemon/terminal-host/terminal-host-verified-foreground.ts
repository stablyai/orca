import { win32 as pathWin32 } from 'node:path'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { RemoteForegroundEvidence } from '#shared/terminal/pty/foreground/foreground-process-evidence'
import {
  resolveVerifiedPosixForegroundAgentProof,
  resolveVerifiedWindowsForegroundAgentProof
} from '../../providers/foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import { resolveVerifiedWslForegroundAgentProof } from '../../providers/foreground/wsl-foreground-agent-identity'
import {
  verifiedForegroundProcessEvidence,
  type VerifiedForegroundProcessEvidence,
  type VerifiedForegroundProcessOutcome
} from '../../providers/foreground/verified-foreground-process-proof'
import { readSessionSpawnPaneKey } from './terminal-host-session-listing'
import type { Session } from '../sessions/session'

const MAY_BE_GIT_BASH_LAUNCHER = /(?:^|\\)bin\\bash\.exe$/i

export function isGitBashLauncher(session: Session): boolean {
  return MAY_BE_GIT_BASH_LAUNCHER.test(pathWin32.normalize(session.shellPath ?? ''))
}

export class HostForeground {
  private verified: VerifiedForegroundProcessOutcome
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
      posixForeground,
      this.session.stepScriptTarget
    )
  }

  reset(): void {
    this.verified = undefined
  }

  result(): VerifiedForegroundProcessEvidence {
    return verifiedForegroundProcessEvidence(this.verified)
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
): Promise<VerifiedForegroundProcessOutcome> {
  const isWslPane = Boolean(session.wslDistro) || isWslShellName(session.shellPath)
  if (isWslPane) {
    const guestForegroundHidden = foregroundProcess === null || isWslShellName(foregroundProcess)
    if (
      !session.stepScriptTarget &&
      !guestForegroundHidden &&
      !foregroundNeedsExecutableVerification(foregroundProcess)
    ) {
      return undefined
    }
    return resolveVerifiedWslForegroundAgentProof({
      distro: session.wslDistro,
      paneKey: readSessionSpawnPaneKey(session),
      stepScriptTarget: session.stepScriptTarget
    })
  }
  if (!session.stepScriptTarget && !foregroundNeedsExecutableVerification(foregroundProcess)) {
    return undefined
  }
  try {
    const rows = fresh ? await readWindowsProcessTableFresh() : await readWindowsProcessTable()
    return await resolveVerifiedWindowsForegroundAgentProof(rows, session.pid, {
      stepScriptTarget: session.stepScriptTarget
    })
  } catch {
    return null
  }
}

export async function resolveTerminalHostVerifiedPosixForeground(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  foregroundProcess: string | null,
  stepScriptTarget?: Session['stepScriptTarget']
): Promise<VerifiedForegroundProcessOutcome> {
  const verified = await resolveVerifiedPosixForegroundAgentProof(rows, rootPid, {
    stepScriptTarget
  })
  if (verified) {
    return verified
  }
  return stepScriptTarget || foregroundNeedsExecutableVerification(foregroundProcess)
    ? null
    : undefined
}
