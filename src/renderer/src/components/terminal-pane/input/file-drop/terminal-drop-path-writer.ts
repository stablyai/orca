import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { separateImagePasteFromFollowingText } from '../../../../../../shared/terminal/input/image-paste-following-text'
import { shellEscapePath } from '../../../../../../shared/shell/launch/shell-path-quoting'
import { quotePowerShellLiteral } from '../../../../../../shared/shell/launch/powershell-native-argument'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import '../paste/terminal-bracketed-paste'
import { wrapTerminalBracketedPasteText } from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import {
  canPasteImageDropPathRaw,
  formatImageDropPasteText,
  isImageDropPath
} from '../../../../../../shared/terminal/input/image-path-paste'
import {
  type CapturedTerminalDropTarget,
  getCurrentTerminalDropTransport
} from './terminal-drop-target'
import { resolveTerminalDropTextShellFamily, type TerminalTargetShell } from './terminal-drop-shell'
import { TERMINAL_PASTE_OPERATION_TIMEOUT_MS } from '../paste/terminal-paste-limits'
import { runTerminalPasteOperationWithTimeout } from '../paste/terminal-paste-operation-timeout'
import { writeTerminalPastePtyInput } from '../paste/terminal-pty-paste-writer'
import type { TerminalDropWriteFailureReason } from './terminal-drop-write-failure'

function isAsciiControlCode(code: number): boolean {
  return code < 0x20 || code === 0x7f
}

function hasAsciiControlByte(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (isAsciiControlCode(value.charCodeAt(i))) {
      return true
    }
  }
  return false
}

// Never emit raw control bytes (e.g. ^C, CR, LF, ESC) unbracketed to a PTY.
function formatDroppedPathForShell(path: string, targetShell: TerminalTargetShell): string {
  if (!hasAsciiControlByte(path)) {
    return shellEscapePath(path, targetShell)
  }
  if (targetShell === 'windows') {
    let cleaned = ''
    for (let i = 0; i < path.length; i += 1) {
      if (!isAsciiControlCode(path.charCodeAt(i))) {
        cleaned += path[i]
      }
    }
    return shellEscapePath(cleaned, 'windows')
  }
  let escaped = "$'"
  for (let i = 0; i < path.length; i += 1) {
    const ch = path[i]
    const code = path.charCodeAt(i)
    if (ch === '\\' || ch === "'") {
      escaped += `\\${ch}`
    } else if (code === 0x09) {
      escaped += '\\t'
    } else if (code === 0x0a) {
      escaped += '\\n'
    } else if (code === 0x0d) {
      escaped += '\\r'
    } else if (isAsciiControlCode(code)) {
      escaped += `\\x${code.toString(16).padStart(2, '0')}`
    } else {
      escaped += ch
    }
  }
  return `${escaped}'`
}

function formatTypedPathForShell(
  path: string,
  targetShell: TerminalTargetShell,
  shellOverride: string | null | undefined,
  gitBashAvailable?: boolean
): string {
  const shellFamily = resolveTerminalDropTextShellFamily({
    targetShell,
    shellOverride,
    ...(gitBashAvailable !== undefined ? { gitBashAvailable } : {})
  })
  if (shellFamily === 'powershell') {
    return quotePowerShellLiteral(path)
  }
  return formatDroppedPathForShell(path, shellFamily === 'posix' ? 'posix' : 'windows')
}

type TerminalDropPathWriteResult = {
  sentAnyPath: boolean
  targetCurrent: boolean
  pathsWritten: number
  failureReason?: TerminalDropWriteFailureReason
}

export async function writeTerminalDropPathsToCapturedTarget({
  dropTarget,
  manager,
  paneTransports,
  paths,
  targetShell,
  pathFormat = 'drop',
  configuredShell,
  gitBashAvailable,
  operationTimeoutMs = TERMINAL_PASTE_OPERATION_TIMEOUT_MS
}: {
  dropTarget: CapturedTerminalDropTarget
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  paths: readonly string[]
  targetShell: TerminalTargetShell
  /** Drops use image paste frames; typed path insertion is plain shell text. */
  pathFormat?: 'drop' | 'text'
  configuredShell?: string | null
  gitBashAvailable?: boolean
  operationTimeoutMs?: number
}): Promise<TerminalDropPathWriteResult> {
  let sentAnyPath = false
  let pathsWritten = 0
  for (const [index, path] of paths.entries()) {
    // Async writes can outlive the targeted pane or PTY; preserve the captured identity.
    const liveTransport = getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)
    if (!liveTransport) {
      return { sentAnyPath, targetCurrent: false, pathsWritten, failureReason: 'target-stale' }
    }
    // TUIs detect image attachments from bracketed paths (like clipboard screenshots). Paste safe paths raw and shell-sensitive paths escaped; agents undo escapes. Control-byte paths that framing would alter, and non-images, stay typed and shell-escaped.
    // Separate adjacent paths unless both are raw image frames: TUIs self-delimit those, but shells ignore frame boundaries and need a separator for escaped paths.
    const imagePasteText = isImageDropPath(path)
      ? formatImageDropPasteText(path, targetShell)
      : null
    const pathIsRawPasteImage = imagePasteText === path
    const nextPath = paths[index + 1]
    const nextPathIsRawPasteImage =
      nextPath !== undefined &&
      isImageDropPath(nextPath) &&
      canPasteImageDropPathRaw(nextPath, targetShell)
    const needsSeparatorAfterImage =
      nextPath !== undefined && !(pathIsRawPasteImage && nextPathIsRawPasteImage)
    const payload =
      pathFormat === 'text'
        ? `${formatTypedPathForShell(
            path,
            targetShell,
            liveTransport.getLocalSessionMetadata?.()?.shellOverride ?? configuredShell,
            gitBashAvailable
          )} `
        : imagePasteText !== null
          ? separateImagePasteFromFollowingText(
              wrapTerminalBracketedPasteText(imagePasteText),
              needsSeparatorAfterImage
            )
          : `${formatDroppedPathForShell(path, targetShell)} `
    const writeResult = await runTerminalPasteOperationWithTimeout(
      (signal) => writeTerminalPastePtyInput(liveTransport, payload, 'driving', signal),
      operationTimeoutMs
    ).catch(() => null)
    if (writeResult === null) {
      return { sentAnyPath, targetCurrent: false, pathsWritten, failureReason: 'write-rejected' }
    }
    if (writeResult.timedOut) {
      return { sentAnyPath, targetCurrent: false, pathsWritten, failureReason: 'operation-timeout' }
    }
    if (!writeResult.value) {
      return { sentAnyPath, targetCurrent: false, pathsWritten, failureReason: 'write-rejected' }
    }
    pathsWritten += 1
    sentAnyPath = true
  }
  return {
    sentAnyPath,
    targetCurrent: Boolean(getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)),
    pathsWritten
  }
}
