import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import {
  getFreshProcessTableSnapshot,
  getProcessTableSnapshot
} from '#shared/process-observation/tables/process-table-snapshot-reader'
import {
  resolveVerifiedPosixForegroundAgentProof,
  resolveVerifiedWindowsForegroundAgentProof
} from '../foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import { ptyPaneKey } from '../../pty/pane/key-state'
import { resolveVerifiedWslForegroundAgentProof } from '../foreground/wsl-foreground-agent-identity'
import type { VerifiedForegroundProcessOutcome } from '../foreground/verified-foreground-process-proof'
import { ptyShellPath, ptyWslDistroById } from './local-pty-provider-state'

function foregroundNeedsVerification(foregroundProcess: string | null): boolean {
  return (
    foregroundProcess !== null &&
    (requiresVerifiedForegroundAgent(recognizeAgentProcess(foregroundProcess)?.agent) ||
      isAgentForegroundWrapperProcess(foregroundProcess))
  )
}

export async function resolveLocalPtyVerifiedForegroundProof(args: {
  id: string
  foregroundProcess: string | null
  steadyState: boolean
  procPid: number
  shellPid: number
}): Promise<VerifiedForegroundProcessOutcome> {
  if (process.platform === 'win32') {
    const distro = ptyWslDistroById.get(args.id)
    const isWsl = Boolean(distro) || isWslShellName(ptyShellPath.get(args.id))
    if (isWsl) {
      // Windows only sees wsl.exe, so the guest decides whether the pane's foreground agent is verified.
      const guestForegroundHidden =
        args.foregroundProcess === null || isWslShellName(args.foregroundProcess)
      if (!guestForegroundHidden && !foregroundNeedsVerification(args.foregroundProcess)) {
        return undefined
      }
      return resolveVerifiedWslForegroundAgentProof({
        distro: distro || undefined,
        paneKey: ptyPaneKey.get(args.id)
      })
    }
  }
  if (!foregroundNeedsVerification(args.foregroundProcess)) {
    return undefined
  }
  if (process.platform === 'win32') {
    try {
      const rows = args.steadyState
        ? await readWindowsProcessTable()
        : await readWindowsProcessTableFresh()
      return await resolveVerifiedWindowsForegroundAgentProof(rows, args.shellPid)
    } catch {
      return null
    }
  }
  try {
    const rows = args.steadyState
      ? await getProcessTableSnapshot()
      : await getFreshProcessTableSnapshot()
    return await resolveVerifiedPosixForegroundAgentProof(rows, args.procPid)
  } catch {
    return null
  }
}
