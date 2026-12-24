import type { ExecutionHostId } from '../../execution-host/execution-host'
export type AgentSessionWorkspaceKind = 'git-worktree' | 'folder'

/** WSL shares the local host id but has a distinct filesystem, account root and process namespace; isolate sessions from native twins. */
export type AgentSessionExecutionLocation = {
  executionHostId: ExecutionHostId
  /** Distro name when the provider runs inside WSL; null for native and remote hosts. */
  wslDistro: string | null
  workspaceId: string
  workspaceKind: AgentSessionWorkspaceKind
}

export type ThreadOrigin = {
  kind: 'new-thread'
  windowKey: string
  windowGeneration?: string
  connectionId: string
  callerKey: 'desktop-renderer'
  generation: string
  tabId: string
  pendingSource?: string
  retiredTo?: string
}
export type ThreadDirectory = {
  path: string
  real: string
  device: string
  inode: string
  birth: string
}
export type ThreadLocationFields = {
  threadOrigin?: ThreadOrigin
  threadDirectory?: ThreadDirectory
}

// 旧记录允许完全缺少位置字段，新凭据不能靠缺失字段通过校验。
export function validThreadLocationFields(record: Record<string, unknown>) {
  const { threadOrigin: origin, threadDirectory: directory } = record
  const string = (v: unknown) =>
    typeof v === 'string' && v.length > 0 && v.length <= 32768 && !v.includes('\0')
  const row = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v)
  const decimal = (v: unknown) => typeof v === 'string' && /^-?\d{1,24}$/.test(v)
  return (
    (origin === undefined ||
      (row(origin) &&
        origin.kind === 'new-thread' &&
        (origin.windowGeneration === undefined || string(origin.windowGeneration)) &&
        origin.callerKey === 'desktop-renderer' &&
        [origin.windowKey, origin.connectionId, origin.generation, origin.tabId].every(string) &&
        (origin.pendingSource === undefined ||
          (string(origin.pendingSource) &&
            directory !== undefined &&
            origin.retiredTo === undefined)) &&
        (origin.retiredTo === undefined || string(origin.retiredTo)))) &&
    (directory === undefined ||
      (row(directory) &&
        string(directory.path) &&
        string(directory.real) &&
        [directory.device, directory.inode, directory.birth].every(decimal)))
  )
}
