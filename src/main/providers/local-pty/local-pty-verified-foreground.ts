import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '../../../shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '../../../shared/shell/launch/local-windows-terminal-runtime'
import {
  getFreshProcessTableSnapshot,
  getProcessTableSnapshot
} from '../../../shared/process-observation/tables/process-table-snapshot-reader'
import {
  resolveVerifiedPosixForegroundAgent,
  resolveVerifiedWindowsForegroundAgent
} from '../foreground/foreground-agent-identity'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh
} from '../../windows/windows-process-table'
import { ptyShellPath, ptyWslDistroById } from './local-pty-provider-state'

export async function resolveLocalPtyVerifiedForegroundAgent(args: {
  id: string
  foregroundProcess: string | null
  steadyState: boolean
  procPid: number
  shellPid: number
}): Promise<TuiAgent | null | undefined> {
  if (
    args.foregroundProcess === null ||
    !(
      requiresVerifiedForegroundAgent(recognizeAgentProcess(args.foregroundProcess)?.agent) ||
      isAgentForegroundWrapperProcess(args.foregroundProcess)
    )
  ) {
    return undefined
  }
  if (process.platform === 'win32') {
    const isWsl =
      Boolean(ptyWslDistroById.get(args.id)) || isWslShellName(ptyShellPath.get(args.id))
    if (isWsl) {
      return null
    }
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
