import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpDialect } from './acp-dialect'

/** The dialect a started session runs: a build that does not advertise prompt steering queues. */
export function acpInitializedDialect(
  dialect: AcpDialect,
  initialized: InitializeResponse
): AcpDialect {
  if (!dialect.promptSteers || dialect.promptSteersAdvertised?.(initialized) !== false) {
    return dialect
  }
  return { ...dialect, promptSteers: undefined, steerReadEndsPrompt: undefined }
}
