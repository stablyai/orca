import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { readPtyForegroundGroup } from '../../pty/process-retirement/pty-master-foreground-observation'
import { ptyIncarnations, ptyProcesses } from './local-pty-provider-state'

/** Only the in-process owner can check the runtime's turn and attempt input without a transport queue. */
export function bindLocalGuardedWorkerStop(ptyId: string, incarnationId: string) {
  const proc = ptyProcesses.get(ptyId)
  if (
    !proc?.supportsForegroundByteWrite ||
    !proc.tryWriteForegroundByte ||
    !proc.readForegroundCommand ||
    ptyIncarnations.get(ptyId) !== incarnationId
  ) {
    return undefined
  }

  return (agent: 'claude' | 'codex', key: string, deadline: number): boolean => {
    if (
      key.length !== 1 ||
      Date.now() >= deadline ||
      ptyProcesses.get(ptyId) !== proc ||
      ptyIncarnations.get(ptyId) !== incarnationId
    ) {
      return false
    }
    const group = readPtyForegroundGroup(proc)
    const command = group ? proc.readForegroundCommand?.(group) : undefined
    return Boolean(
      group &&
      recognizeAgentProcessFromCommandLine(command)?.agent === agent &&
      Date.now() < deadline &&
      proc.tryWriteForegroundByte?.(group, key.charCodeAt(0))
    )
  }
}
