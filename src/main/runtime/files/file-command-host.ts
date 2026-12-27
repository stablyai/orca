import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ResolvedRuntimeFileTarget } from './file-target'
import type { RuntimeGitTarget } from '../integrations/git/runtime-git-command-target'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeNavigationTarget } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import type {
  RuntimeEditorFileOpen,
  RuntimeFileOpenPosition
} from '../../../shared/file-access/runtime-editor-file-open'
import type {
  NativeChatMediaPathRequest,
  NativeChatMediaPathResolution
} from '../../native-chat/conversation-files/native-chat-media-path'

export type RuntimeFileCommandHost = {
  getRuntimeId(): string
  /** Before a local file save: what records it once it lands (a bot's MEMORY.md); null for others. */
  beforeEditorSave?(path: string): Promise<((saved: string) => void) | null>
  requireStore(): RuntimeStore
  resolveRuntimeFileTarget(selector: string): Promise<ResolvedRuntimeFileTarget>
  resolveKnownWorkspaceFileTarget?(
    absolutePath: string,
    executionHostId: ExecutionHostId
  ): Promise<(ResolvedRuntimeFileTarget & { relativePath: string }) | null>
  resolveTerminalCwd?(terminalHandle: string): string | null | Promise<string | null>
  resolveTerminalFileUriHostname?(terminalHandle: string): string | null | Promise<string | null>
  resolveNativeChatMediaPath?(
    request: NativeChatMediaPathRequest
  ): Promise<NativeChatMediaPathResolution>
  // executionHostId distinguishes runtime/local hosts; connectionId cannot. See runtime-git/file-command-target.
  resolveRuntimeGitTarget(selector: string): Promise<RuntimeGitTarget>
  openFile(
    worktreeId: string,
    filePath: string,
    relativePath: string,
    runtimeEnvironmentId?: string | null,
    navigation?: RuntimeNavigationTarget,
    position?: RuntimeFileOpenPosition,
    hostFile?: Pick<RuntimeEditorFileOpen, 'hostAuthorizedPath' | 'readOnly'>
  ): void | Promise<void>
  openDiff(
    worktreeId: string,
    filePath: string,
    relativePath: string,
    staged: boolean,
    runtimeEnvironmentId?: string | null,
    navigation?: RuntimeNavigationTarget,
    oldPath?: string
  ): void | Promise<void>
}
