import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PtyPaneKeys } from '../identity/pty-pane-keys'

export type PtyHookRowJoin = {
  handles: string[]
  paneKeys: Set<string>
  hookRows: readonly AgentStatusIpcPayload[]
}

export type PtyHookRowsHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getHandles(ptyId: string): string[]
  getPaneKeyForHandle(handle: string): string | null
  /** The hook store's rows for one pane; null before the store is bound. */
  getPaneReader(): ((paneKey: string) => AgentStatusIpcPayload[]) | null
  readPublicRows(paneKey: string, handle: string): AgentStatusIpcPayload[] | undefined
  readAll(): AgentStatusIpcPayload[] | undefined
}

/** The agent hook rows a terminal answers to, whichever pane key or handle they were filed under. */
export class PtyHookRows {
  constructor(
    private readonly host: PtyHookRowsHost,
    private readonly paneKeys: PtyPaneKeys
  ) {}

  /** Hook rows for every pane key and handle the PTY answers to. A given handle (the prompt guard's) also reads its
   *  public rows, including the pane the hook server indexed it under, which a moved pane no longer names. */
  read(ptyId: string, handle?: string): PtyHookRowJoin | null {
    if (!this.host.getPty(ptyId) && !handle) {
      return null
    }
    const paneKeys = this.paneKeys.collectWithRaw(ptyId)
    const handles = this.host.getHandles(ptyId)
    const handlePaneKey = handle ? this.host.getPaneKeyForHandle(handle) : null
    if (handlePaneKey) {
      paneKeys.add(handlePaneKey)
    }
    if (handle && !handles.includes(handle)) {
      handles.push(handle)
    }
    const handleRows = handle ? this.host.readPublicRows(handlePaneKey ?? '', handle) : undefined
    const readPane = this.host.getPaneReader()
    const paneRows = readPane
      ? [
          ...new Set(
            [...paneKeys].flatMap((key) =>
              handleRows && key === handlePaneKey ? [] : readPane(key)
            )
          )
        ]
      : this.host.readAll()
    if (!paneRows && !handleRows) {
      return null
    }
    return { handles, paneKeys, hookRows: [...(paneRows ?? []), ...(handleRows ?? [])] }
  }
}
