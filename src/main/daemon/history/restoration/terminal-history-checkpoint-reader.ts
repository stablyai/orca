import { access } from 'node:fs/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import { isTerminalOscLinkRanges } from '#shared/terminal/links/terminal-osc-link-ranges'
import {
  isTerminalHistoryContentError,
  readTerminalHistoryJsonAsync
} from '../storage/terminal-history-file-reader'
import { TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES } from '../storage/terminal-history-file-limits'
import { isValidTerminalHistorySize } from './terminal-history-dimensions'
import type { TerminalCheckpointFile } from '../../protocol/daemon-checkpoint-file'
import type { TerminalModes } from '../../protocol/terminal-modes'
import { parseTerminalOwner } from '#shared/terminal/pty/lifecycle/terminal-owner'
import { isNonNegativeSafeInteger } from '#shared/validation/non-negative-safe-integer'

export type TerminalHistoryCheckpointRead =
  | { status: 'missing'; couldNotRead?: true }
  | { status: 'readable'; checkpoint: TerminalCheckpointFile }
  | { status: 'unreadable'; couldNotRead?: true }

export async function readTerminalHistoryCheckpoint(
  path: string
): Promise<TerminalHistoryCheckpointRead> {
  try {
    await access(path)
  } catch (error) {
    return { status: 'missing', ...(isFileMissing(error) ? {} : { couldNotRead: true }) }
  }
  try {
    const value = await readTerminalHistoryJsonAsync<unknown>(
      path,
      TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES
    )
    return isTerminalCheckpointFile(value)
      ? { status: 'readable', checkpoint: value }
      : { status: 'unreadable' }
  } catch (error) {
    return {
      status: 'unreadable',
      ...(isTerminalHistoryContentError(error) ? {} : { couldNotRead: true })
    }
  }
}

export function isTerminalCheckpointFile(value: unknown): value is TerminalCheckpointFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const checkpoint = value as Partial<TerminalCheckpointFile>
  return (
    typeof checkpoint.snapshotAnsi === 'string' &&
    typeof checkpoint.scrollbackAnsi === 'string' &&
    typeof checkpoint.rehydrateSequences === 'string' &&
    (checkpoint.cwd === null || typeof checkpoint.cwd === 'string') &&
    isValidTerminalHistorySize(checkpoint.cols, checkpoint.rows) &&
    isTerminalModes(checkpoint.modes) &&
    isNonNegativeSafeInteger(checkpoint.scrollbackLines) &&
    (checkpoint.generation === undefined || isNonNegativeSafeInteger(checkpoint.generation)) &&
    (checkpoint.pendingOutputSeq === undefined ||
      isNonNegativeSafeInteger(checkpoint.pendingOutputSeq)) &&
    (checkpoint.shellId === undefined || typeof checkpoint.shellId === 'string') &&
    typeof checkpoint.checkpointedAt === 'string' &&
    (checkpoint.oscLinks === undefined || isTerminalOscLinkRanges(checkpoint.oscLinks)) &&
    (checkpoint.pendingEscapeTailAnsi === undefined ||
      typeof checkpoint.pendingEscapeTailAnsi === 'string') &&
    (checkpoint.lastTitle === undefined || typeof checkpoint.lastTitle === 'string') &&
    (checkpoint.terminalOwner === undefined ||
      parseTerminalOwner(checkpoint.terminalOwner) !== undefined)
  )
}

function isTerminalModes(value: unknown): value is TerminalModes {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const modes = value as Partial<TerminalModes>
  return (
    typeof modes.bracketedPaste === 'boolean' &&
    typeof modes.mouseTracking === 'boolean' &&
    typeof modes.applicationCursor === 'boolean' &&
    typeof modes.alternateScreen === 'boolean' &&
    (modes.mouseTrackingMode === undefined ||
      ['none', 'x10', 'vt200', 'drag', 'any'].includes(modes.mouseTrackingMode)) &&
    (modes.sgrMouseMode === undefined || typeof modes.sgrMouseMode === 'boolean') &&
    (modes.sgrMousePixelsMode === undefined || typeof modes.sgrMousePixelsMode === 'boolean') &&
    (modes.kittyKeyboardFlags === undefined || isNonNegativeSafeInteger(modes.kittyKeyboardFlags))
  )
}
