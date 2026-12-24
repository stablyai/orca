import { clipboard } from 'electron'
import { CLIPBOARD_TEXT_READ_MAX_BYTES } from '../../../shared/clipboard/clipboard-text'
import { isCurrentLinuxWaylandSession } from '../../startup/linux-display/current-linux-wayland-session'
import { runWaylandClipboardHelper } from './wayland-clipboard-helper'

const PRIMARY_SELECTION_READ_TIMEOUT_MS = 2000
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

async function readWaylandPrimarySelectionText(): Promise<string | null> {
  try {
    const result = await runWaylandClipboardHelper({
      args: ['--read-primary'],
      timeoutMs: PRIMARY_SELECTION_READ_TIMEOUT_MS,
      captureStdoutAsBytes: true,
      maxOutputBytes: CLIPBOARD_TEXT_READ_MAX_BYTES
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated || !result.stdoutBytes) {
      return null
    }
    return utf8Decoder.decode(result.stdoutBytes)
  } catch {
    return null
  }
}

export async function readLinuxPrimarySelectionText(): Promise<string> {
  if (isCurrentLinuxWaylandSession()) {
    const text = await readWaylandPrimarySelectionText()
    if (text !== null) {
      return text
    }
  }
  return clipboard.selection.readText()
}
