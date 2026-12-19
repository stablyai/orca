import { computerUseErrorRecoveryData } from '../../shared/computer/computer-use-error-recovery'
import type { CliErrorContext } from '../output/cli-error-context'
import { RuntimeClientError } from '../runtime/connection/types'

// Older servers do not include this recovery hint in error data.
export function computerSidecarExitRecovery(error: unknown, context: CliErrorContext) {
  if (
    context.commandPath?.[0] !== 'computer' ||
    !(error instanceof RuntimeClientError) ||
    error.code !== 'accessibility_error' ||
    !error.message.startsWith('computer sidecar exited with code')
  ) {
    return undefined
  }
  return computerUseErrorRecoveryData('accessibility_error', error.message)
}
