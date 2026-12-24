import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ParsedAgentStatusPayload } from '../../../../shared/agent-status/contracts/agent-status-types'
import { FreehandScreenStatusTracker } from '../../../../shared/agent-status/output/freehand-screen-status'
import { recognizeAgentProcessFromCommandLine } from '../../../../shared/agent-status/process/agent-process-recognition'
import type { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'

const trackers = new WeakMap<HeadlessEmulator, FreehandScreenStatusTracker>()
const launchIdentities = new WeakMap<HeadlessEmulator, { command?: string; freehand: boolean }>()

function resolveFreehandTracker(
  emulator: HeadlessEmulator,
  data: string,
  startupCommand: string | undefined,
  launchAgent: string | null | undefined,
  launchCommandAgent: string | null | undefined,
  foregroundAgent: string | null | undefined,
  readStatus: () => Pick<AgentStatusIpcPayload, 'agentType'> | undefined
): FreehandScreenStatusTracker | null {
  let tracker = trackers.get(emulator)
  if (tracker) {
    return tracker
  }
  let isFreehand =
    launchAgent === 'freehand' ||
    launchCommandAgent === 'freehand' ||
    foregroundAgent === 'freehand'
  if (!isFreehand) {
    let identity = launchIdentities.get(emulator)
    if (!identity || identity.command !== startupCommand) {
      identity = {
        command: startupCommand,
        freehand: recognizeAgentProcessFromCommandLine(startupCommand)?.agent === 'freehand'
      }
      launchIdentities.set(emulator, identity)
    }
    isFreehand = identity.freehand
  }
  if (!isFreehand) {
    // Freehand started inside a plain shell earns a tracker once its hook row identifies the pane.
    if (
      !data.includes('─') &&
      !data.includes('enter queues') &&
      !data.includes('esc to interrupt') &&
      !data.includes('? for shortcuts')
    ) {
      return null
    }
    if (readStatus()?.agentType !== 'freehand') {
      return null
    }
  }
  tracker = new FreehandScreenStatusTracker()
  trackers.set(emulator, tracker)
  return tracker
}

export function observeFreehandTerminalStatus(
  emulator: HeadlessEmulator,
  data: string,
  startupCommand: string | undefined,
  launchAgent: string | null | undefined,
  launchCommandAgent: string | null | undefined,
  foregroundAgent: string | null | undefined,
  readStatus: () => AgentStatusIpcPayload | undefined,
  outputObservedAt = Date.now()
): ParsedAgentStatusPayload | null {
  const tracker = resolveFreehandTracker(
    emulator,
    data,
    startupCommand,
    launchAgent,
    launchCommandAgent,
    foregroundAgent,
    readStatus
  )
  if (!tracker) {
    return null
  }
  return tracker.observe(
    () => emulator.getVisibleLines(),
    readStatus,
    {
      insideFrame: emulator.isSynchronizedOutput,
      hasPartialEscapeTail: emulator.partialEscapeTailAnsi.length > 0
    },
    outputObservedAt
  )
}
