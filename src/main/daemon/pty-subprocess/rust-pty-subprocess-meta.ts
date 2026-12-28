import { getPtyCellSize } from '../../pty/resize-native-pty'
import type * as pty from 'node-pty'
import type { RustPtySubprocessMeta } from '../sessions/session-subprocess-handle'

type RustPtyHandleLike = pty.IPty & {
  isRustPtyHost: true
  handleId: number
  ptsName?: string
  hasJob: boolean
  usesSystemConpty: boolean
  getUtf8Carry: () => Buffer
  getForegroundProcessGroup: () => number | null | undefined
  detachLocally: () => void
}

function isRustPtyHandleLike(proc: pty.IPty): proc is RustPtyHandleLike {
  return (
    'isRustPtyHost' in proc &&
    proc.isRustPtyHost === true &&
    'handleId' in proc &&
    typeof proc.handleId === 'number' &&
    'getUtf8Carry' in proc &&
    typeof proc.getUtf8Carry === 'function'
  )
}

export function extractRustPtySubprocessMeta(args: {
  proc: pty.IPty
  shellPath: string
  spawnCwd: string
  env: Record<string, string>
  reportsChildExitStatus: boolean
  startupCommandDeliveredInShellArgs: boolean
}): RustPtySubprocessMeta | undefined {
  if (!isRustPtyHandleLike(args.proc)) {
    return undefined
  }
  const proc = args.proc
  return {
    ptyId: proc.handleId,
    pid: proc.pid,
    ...(proc.ptsName ? { ptsName: proc.ptsName } : {}),
    hasJob: proc.hasJob,
    usesSystemConpty: proc.usesSystemConpty,
    shellPath: args.shellPath,
    shellCwd: args.spawnCwd,
    ...(args.env.PATH ? { shellPathEnv: args.env.PATH } : {}),
    reportsChildExitStatus: args.reportsChildExitStatus,
    startupCommandDeliveredInShellArgs: args.startupCommandDeliveredInShellArgs,
    getCellSize: () => getPtyCellSize(proc),
    getUtf8Carry: () => proc.getUtf8Carry(),
    getForegroundProcessGroup: () => proc.getForegroundProcessGroup(),
    detachLocally: () => proc.detachLocally()
  }
}
