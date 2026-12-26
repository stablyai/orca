import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { getProviderForPty } from '../../../providers/pty/registry'
import { readTerminalKittyFile } from '../../terminal/output/terminal-kitty-file-read'
import type {
  TerminalKittyFileRequest,
  TerminalKittyFileResult
} from '../../../../shared/terminal/images/terminal-kitty-file'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type RuntimeKittyFileHost = {
  resolveLiveLeafForHandle(handle: string): { ptyId: string | null } | null
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getWslDistro(ptyId: string): string | undefined
  resolveWorkspaceSelector(selector: string): Promise<{ path: string }>
  fileRead(ptyId: string, request: TerminalKittyFileRequest, result: TerminalKittyFileResult): void
}

export class RuntimeKittyFileReader {
  constructor(private readonly host: RuntimeKittyFileHost) {}

  async read(
    handle: string,
    request: TerminalKittyFileRequest,
    signal?: AbortSignal
  ): Promise<TerminalKittyFileResult> {
    const leaf = this.host.resolveLiveLeafForHandle(handle)
    const ptyId = leaf?.ptyId
    const pty = ptyId ? this.host.getPty(ptyId) : undefined
    if (!ptyId || !pty?.connected) {
      throw new Error('no_connected_pty')
    }
    if (pty.connectionId) {
      throw new Error('Kitty image file must be read on the terminal execution host')
    }
    getProviderForPty(ptyId)
    const incarnation = pty.incarnationId
    if (request.expectedIncarnationId && request.expectedIncarnationId !== incarnation) {
      throw new Error('terminal_handle_stale')
    }
    const workspacePath = isFloatingWorkspaceId(pty.worktreeId)
      ? null
      : (await this.host.resolveWorkspaceSelector(`id:${physicalWorkspaceOf(pty.worktreeId)}`)).path
    const result = await readTerminalKittyFile(
      request,
      {
        workspacePath,
        wslDistro: this.host.getWslDistro(ptyId) ?? pty.wslDistro
      },
      signal
    )
    if (
      this.host.resolveLiveLeafForHandle(handle)?.ptyId !== ptyId ||
      !pty.connected ||
      this.host.getPty(ptyId) !== pty ||
      pty.incarnationId !== incarnation
    ) {
      throw new Error('terminal_handle_stale')
    }
    this.host.fileRead(ptyId, request, result)
    return result
  }
}
