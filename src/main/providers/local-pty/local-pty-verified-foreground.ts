import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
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
  resolveVerifiedPosixForegroundAgent,
  resolveVerifiedWindowsForegroundAgent
} from '../foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import { ptyPaneKey } from '../../pty/pane/key-state'
import { resolveVerifiedWslForegroundAgent } from '../foreground/wsl-foreground-agent-identity'
import { ptyShellPath, ptyWslDistroById } from './local-pty-provider-state'

function foregroundNeedsVerification(foregroundProcess: string | null): boolean {
  return (
    foregroundProcess !== null &&
    (requiresVerifiedForegroundAgent(recognizeAgentProcess(foregroundProcess)?.agent) ||
      isAgentForegroundWrapperProcess(foregroundProcess))
  )
}

export async function resolveLocalPtyVerifiedForegroundAgent(args: {
  id: string
  foregroundProcess: string | null
  steadyState: boolean
  procPid: number
  shellPid: number
}): Promise<TuiAgent | null | undefined> {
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
      return resolveVerifiedWslForegroundAgent({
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
      return await resolveVerifiedWindowsForegroundAgent(rows, args.shellPid)
    } catch {
      return null
    }
  }
  try {
    const rows = args.steadyState
      ? await getProcessTableSnapshot()
      : await getFreshProcessTableSnapshot()
    return await resolveVerifiedPosixForegroundAgent(rows, args.procPid)
  } catch {
    return null
  }
}
