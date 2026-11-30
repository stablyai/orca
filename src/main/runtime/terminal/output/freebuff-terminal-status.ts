import {
  FreebuffScreenStatusTracker,
  splitFreebuffScreenUpdates
} from '../../../../shared/agent-status/output/freebuff-screen-status'
import { recognizeAgentProcessFromCommandLine } from '../../../../shared/agent-status/process/agent-process-recognition'
import type { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'

const trackers = new WeakMap<HeadlessEmulator, FreebuffScreenStatusTracker>()

function getOrCreateFreebuffTracker(
  emulator: HeadlessEmulator,
  startupCommand: string | undefined,
  launchAgent?: string | null
): FreebuffScreenStatusTracker {
  let tracker = trackers.get(emulator)
  if (!tracker) {
    const identified =
      launchAgent === 'freebuff' ||
      recognizeAgentProcessFromCommandLine(startupCommand)?.agent === 'freebuff'
    tracker = new FreebuffScreenStatusTracker(identified)
    trackers.set(emulator, tracker)
  }
  return tracker
}

export function resolveFreebuffScreenUpdateChunks(
  emulator: HeadlessEmulator,
  data: string,
  startupCommand: string | undefined,
  launchAgent: string | null | undefined,
  preScannedHasFreebuffTitle: boolean | undefined,
  canObserveFreebuff: boolean
): string[] {
  if (data.length === 0) {
    return []
  }
  if (
    !canObserveFreebuff ||
    !shouldSplitFreebuffScreenUpdates(
      emulator,
      data,
      startupCommand,
      launchAgent,
      preScannedHasFreebuffTitle
    )
  ) {
    return [data]
  }
  return splitFreebuffScreenUpdates(data, emulator.partialEscapeTailAnsi)
}

export function shouldSplitFreebuffScreenUpdates(
  emulator: HeadlessEmulator,
  data: string,
  startupCommand: string | undefined,
  launchAgent?: string | null,
  preScannedHasFreebuffTitle?: boolean
): boolean {
  const tracker = getOrCreateFreebuffTracker(emulator, startupCommand, launchAgent)
  if (tracker.isIdentified) {
    return true
  }
  if (preScannedHasFreebuffTitle !== undefined) {
    return preScannedHasFreebuffTitle
  }
  return tracker.hasPendingTitleTail || data.includes('\x1b]')
}

export function observeFreebuffTerminalStatus(
  emulator: HeadlessEmulator,
  data: string,
  startupCommand: string | undefined,
  launchAgent?: string | null,
  preScannedOscTitle?: string | null
) {
  const tracker = getOrCreateFreebuffTracker(emulator, startupCommand, launchAgent)
  return tracker.observe(
    data,
    () => ({
      lines: emulator.getVisibleLines(),
      alternate: emulator.isAlternateScreen
    }),
    {
      ...(preScannedOscTitle !== undefined ? { preScannedOscTitle } : {}),
      screenState: {
        insideFrame: emulator.isSynchronizedOutput,
        hasPartialEscapeTail: emulator.partialEscapeTailAnsi.length > 0
      }
    }
  )
}
