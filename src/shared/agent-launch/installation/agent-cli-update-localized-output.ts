import { HOST_COPY } from '../../host-copy/host-copy'
import type { AgentCliUpdateStopReason } from './agent-cli-update'

/** Translate only the verified span identified by the host; old or unknown hosts keep their copy. */
export function localizeAgentCliUpdateOutput(
  output: string,
  stopReason: AgentCliUpdateStopReason | undefined,
  translate: (code: string, english: string) => string
): string {
  if (stopReason?.code !== 'agentCliUpdaterUnanswerablePrompt') {
    return output
  }
  const { offset } = stopReason
  const english = HOST_COPY.agentCliUpdaterUnanswerablePrompt
  const end = offset + english.length
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (offset > 0 && output[offset - 1] !== '\n') ||
    (end < output.length && output[end] !== '\n') ||
    output.slice(offset, end) !== english
  ) {
    return output
  }
  return output.slice(0, offset) + translate(stopReason.code, english) + output.slice(end)
}
