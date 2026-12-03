import type { RuntimeNativeChatFileContext } from '../../../shared/native-chat/file-access/native-chat-file-context'
import type { RuntimeTerminalPathResolution } from '../../../shared/terminal/runtime-terminal-file-path'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import {
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../../shared/file-access/cross-platform-path'
import { access, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolveTerminalAbsolutePath } from './terminal-file-path'
import { requireRuntimeFileProvider, runtimeFileRouteForTarget } from '../files/file-target'
import { isSafeMobileRelativePath } from '../files/mobile-file-kind'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { isPermissionError } from '../../filesystem/permission-errors'
import type { RuntimeFileCommandHost } from '../files/file-command-host'
import type { RuntimeTerminalArtifacts } from './artifacts/terminal-artifacts'
import { SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE } from '../../../shared/terminal/runtime-terminal-file-path'

type RuntimeTerminalPathHost = Pick<
  RuntimeFileCommandHost,
  | 'requireStore'
  | 'resolveRuntimeFileTarget'
  | 'resolveKnownWorkspaceFileTarget'
  | 'resolveTerminalCwd'
  | 'resolveTerminalFileUriHostname'
  | 'resolveNativeChatMediaPath'
>
type RuntimeTerminalArtifactAuthority = Pick<RuntimeTerminalArtifacts, 'resolveAbsoluteFileGrant'>

export class RuntimeTerminalPathResolver {
  constructor(
    private readonly host: RuntimeTerminalPathHost,
    private readonly artifacts: RuntimeTerminalArtifactAuthority
  ) {}

  // Resolves a mobile terminal tap to a worktree-relative path; relatives resolve against cwd, else the worktree root.
  async resolveTerminalPath(
    worktreeSelector: string,
    pathText: string,
    cwd?: string | null,
    clientId?: string,
    terminalHandle?: string | null,
    crossWorkspace?: boolean,
    nativeChatContext?: RuntimeNativeChatFileContext | null,
    statOnly = false
  ): Promise<RuntimeTerminalPathResolution> {
    // Why: an absent store fails as runtime_unavailable before target resolution.
    this.host.requireStore()
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    const route = runtimeFileRouteForTarget(target)
    const connectionId = route.kind === 'ssh' ? route.connectionId : undefined
    // Mobile may connect after OSC 7; use runtime's latest terminal cwd for taps.
    const normalizedTerminalHandle =
      terminalHandle && terminalHandle.trim().length > 0 ? terminalHandle.trim() : null
    const terminalCwd = normalizedTerminalHandle
      ? await this.host.resolveTerminalCwd?.(normalizedTerminalHandle)
      : null
    const terminalFileUriHostname = normalizedTerminalHandle
      ? await this.host.resolveTerminalFileUriHostname?.(normalizedTerminalHandle)
      : null
    const base = terminalCwd || (cwd && cwd.trim().length > 0 ? cwd : worktree.path)

    const empty: RuntimeTerminalPathResolution = {
      worktree: worktree.id,
      relativePath: null,
      absolutePath: null,
      exists: false,
      isDirectory: false
    }

    const media = nativeChatContext
      ? await this.host.resolveNativeChatMediaPath?.({
          worktreeId: worktree.id,
          worktreePath: worktree.path,
          executionHostId: target.executionHostId,
          pathText,
          context: nativeChatContext
        })
      : undefined
    if (media?.kind === 'ambiguous') {
      return empty
    }

    // Never expand SSH/WSL home-relative grants using this machine's home.
    const isTilde = pathText.startsWith('~/') || pathText.startsWith('~\\')
    if (isTilde && (connectionId || parseWslPath(worktree.path))) {
      return empty
    }
    const expanded =
      media?.kind === 'matched'
        ? media.absolutePath
        : isTilde
          ? resolveRuntimePath(homedir(), pathText.slice(2))
          : pathText
    const absolutePath = resolveTerminalAbsolutePath({
      base,
      expanded,
      worktreePath: worktree.path,
      connectionId,
      terminalFileUriHostname
    })
    const relativePath = relativePathInsideRoot(worktree.path, absolutePath)
    // Cross-workspace retargeting is opt-in; older clients reuse their original workspace in files.open.
    const knownWorkspaceTarget =
      crossWorkspace && relativePath === null
        ? await this.host.resolveKnownWorkspaceFileTarget?.(absolutePath, target.executionHostId)
        : null
    const ownedWorktree = knownWorkspaceTarget?.worktree ?? worktree
    // Replace the full route with the path owner's; optional connection coalescing could stat a sibling local path on SSH.
    const ownedRoute = runtimeFileRouteForTarget(knownWorkspaceTarget ?? target)
    const ownedRelativePath = knownWorkspaceTarget?.relativePath ?? relativePath

    try {
      if (
        ownedRelativePath !== null &&
        (ownedRelativePath === '' || isSafeMobileRelativePath(ownedRelativePath))
      ) {
        const isDirectory =
          (
            await requireRuntimeFileProvider(knownWorkspaceTarget ?? target, this.host).stat(
              absolutePath
            )
          ).type === 'directory'
        // Why: a workspace nested inside this one is inside its root, so the outside-root lookup above never sees it.
        const nestedWorkspace =
          crossWorkspace && isDirectory && !knownWorkspaceTarget && ownedRelativePath !== ''
            ? await this.host.resolveKnownWorkspaceFileTarget?.(
                absolutePath,
                target.executionHostId
              )
            : null
        if (nestedWorkspace?.relativePath === '') {
          return {
            worktree: nestedWorkspace.worktree.id,
            relativePath: '',
            absolutePath,
            exists: true,
            isDirectory: true
          }
        }
        return {
          worktree: ownedWorktree.id,
          relativePath: ownedRelativePath,
          absolutePath,
          exists: true,
          isDirectory,
          openTarget:
            isDirectory || statOnly
              ? undefined
              : {
                  kind: 'worktree-file',
                  provider: ownedRoute.kind,
                  relativePath: ownedRelativePath,
                  absolutePath
                }
        }
      }

      // Why: grants read this machine; answering absent would let the client open its own same-path file instead.
      if (connectionId) {
        throw new Error(SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE)
      }
      if (statOnly) {
        // An unowned Windows drive letter can name a network share; only a click may access it.
        if (process.platform === 'win32' || /^[\\/]{2}/.test(absolutePath)) {
          return empty
        }
        const stats = await stat(absolutePath)
        if (stats.isFile()) {
          await access(absolutePath, constants.R_OK)
        }
        return {
          ...empty,
          absolutePath,
          exists: stats.isFile() || stats.isDirectory(),
          isDirectory: stats.isDirectory()
        }
      }
      // Why: any caller allowed this method can already run commands as this host's user, so no path is off limits.
      return await this.artifacts.resolveAbsoluteFileGrant({
        worktreeId: worktree.id,
        absolutePath,
        clientId
      })
    } catch (error) {
      // Only a passive check outside the workspace treats denied access as an unavailable link.
      if (isENOENT(error) || (statOnly && ownedRelativePath === null && isPermissionError(error))) {
        return {
          ...empty,
          worktree: ownedWorktree.id,
          relativePath: ownedRelativePath,
          absolutePath
        }
      }
      throw error
    }
  }
}
