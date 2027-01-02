import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { separateImagePasteFromFollowingText } from '#shared/terminal/input/image-paste-following-text'
import { hasControlByte } from '#shared/shell/launch/startup-command-submission'
import { shellEscapePath, type TerminalTargetShell } from '#shared/shell/launch/shell-path-quoting'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { wrapTerminalBracketedPasteText } from '#shared/terminal/input/terminal-bracketed-paste-text'
import { formatImageDropPasteText, isImageDropPath } from '#shared/terminal/input/image-path-paste'
import {
  type CapturedTerminalDropTarget,
  getCurrentTerminalDropTransport
} from './terminal-drop-target'
import { TERMINAL_PASTE_OPERATION_TIMEOUT_MS } from '../paste/terminal-paste-limits'
import { runTerminalPasteOperationWithTimeout } from '../paste/terminal-paste-operation-timeout'
import { writeTerminalPastePtyInput } from '../paste/terminal-pty-paste-writer'
import type { TerminalDropWriteFailureReason } from './terminal-drop-write-failure'

function isAsciiControlCode(code: number): boolean {
  return code < 0x20 || code === 0x7f
}

function encodeControlByte(code: number): string {
  if (code === 0x09) {
    return '\\t'
  }
  if (code === 0x0a) {
    return '\\n'
  }
  if (code === 0x0d) {
    return '\\r'
  }
  return `\\x${code.toString(16).padStart(2, '0')}`
}

// Never emit raw control bytes (e.g. ^C, CR, LF, ESC) unbracketed to a PTY.
// Keep non-control text outside $'...' so shells without ANSI-C quoting (dash, fish) cannot break out on \'.
function formatDroppedPathForShell(path: string, targetShell: TerminalTargetShell): string {
  if (!hasControlByte(path)) {
    return shellEscapePath(path, targetShell)
  }
  let output = ''
  let plain = ''
  let controls = ''
  const flushPlain = (): void => {
    if (plain) {
      output += quoteStartupArg(plain, 'posix')
      plain = ''
    }
  }
  const flushControls = (): void => {
    if (controls) {
      output += `$'${controls}'`
      controls = ''
    }
  }
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i)
    if (isAsciiControlCode(code)) {
      flushPlain()
      controls += encodeControlByte(code)
    } else {
      flushControls()
      plain += path[i]
    }
  }
  flushPlain()
  flushControls()
  return output
}

type TerminalDropPathWriteResult = {
  writtenIndices: number[]
  skippedControlPaths: boolean
  targetCurrent: boolean
  failureReason?: TerminalDropWriteFailureReason
}

export async function writeTerminalDropPathsToCapturedTarget({
  dropTarget,
  manager,
  paneTransports,
  paths,
  targetShell,
  operationTimeoutMs = TERMINAL_PASTE_OPERATION_TIMEOUT_MS,
  waitsForReconnect = false,
  hasTypedDraft
}: {
  dropTarget: CapturedTerminalDropTarget
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  paths: readonly string[]
  targetShell: TerminalTargetShell
  operationTimeoutMs?: number
  /** Uploads only: no other drop offers Copy paths when its held path is withdrawn. */
  waitsForReconnect?: boolean
  /** Read before every path: a reconnect can hold one long enough for typing to follow it. */
  hasTypedDraft?: () => boolean
}): Promise<TerminalDropPathWriteResult> {
  // Windows shells have no common control escape. Stripping a byte can name a different file.
  const pending = paths
    .map((path, index) => ({ path, index }))
    .filter(({ path }) => targetShell === 'posix' || !hasControlByte(path))
  const writtenIndices: number[] = []
  function currentTransport(): PtyTransport | null {
    const transport = getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)
    return waitsForReconnect || transport?.isConnected() ? transport : null
  }
  function result(
    targetCurrent: boolean,
    failureReason?: TerminalDropWriteFailureReason
  ): TerminalDropPathWriteResult {
    return {
      writtenIndices,
      skippedControlPaths: pending.length < paths.length,
      targetCurrent,
      failureReason
    }
  }
  for (const [position, { path, index }] of pending.entries()) {
    // Async writes can outlive the targeted pane or PTY; preserve the captured identity.
    const liveTransport = currentTransport()
    if (!liveTransport) {
      return result(false, 'target-stale')
    }
    if (hasTypedDraft?.()) {
      return result(true, 'draft-typed')
    }
    // TUIs detect image attachments from bracketed paths (like clipboard screenshots). Paste safe paths raw and shell-sensitive paths escaped; agents undo escapes. Control-byte paths that framing would alter, and non-images, stay typed and shell-escaped.
    // Shells ignore paste frame boundaries, so every path needs a separator before the next one.
    const imagePasteText = isImageDropPath(path)
      ? formatImageDropPasteText(path, targetShell)
      : null
    const payload =
      imagePasteText !== null
        ? separateImagePasteFromFollowingText(
            wrapTerminalBracketedPasteText(imagePasteText),
            position < pending.length - 1
          )
        : `${formatDroppedPathForShell(path, targetShell)} `
    // A path held for a reconnect that never delivers it missed its terminal; the terminal did not refuse it.
    const wasReconnecting =
      waitsForReconnect &&
      (!liveTransport.isConnected() || liveTransport.isHoldingInput?.() === true)
    const writeResult = await runTerminalPasteOperationWithTimeout(
      (signal) =>
        writeTerminalPastePtyInput(liveTransport, payload, 'driving', signal, waitsForReconnect),
      operationTimeoutMs
    )
    if (writeResult.timedOut) {
      return result(false, wasReconnecting ? 'target-stale' : 'operation-timeout')
    }
    if (!writeResult.value) {
      return result(false, wasReconnecting ? 'target-stale' : 'write-rejected')
    }
    writtenIndices.push(index)
  }
  return result(Boolean(currentTransport()))
}
