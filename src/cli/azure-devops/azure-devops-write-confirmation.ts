import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

/** Refuses with a preview unless --confirm: an agent must show the user the change first. */
export function requireAzureDevOpsWriteConfirmation(
  context: HandlerContext,
  preview: string
): void {
  if (context.flags.get('confirm') !== true) {
    throw new RuntimeClientError(
      'confirmation_required',
      `${preview}\nNothing was changed. Show this to the user and rerun with --confirm once they approve.`
    )
  }
}
