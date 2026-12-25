import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

/** The call's output so far; most agents resend it whole, some send only what is new. */
export function wholeOutput(
  update: ToolCallUpdate,
  dialect: AcpDialect,
  supplied: string | undefined,
  held: string | undefined
): string | undefined {
  return update.content?.length && dialect.toolContentAppends?.(update)
    ? `${held ?? ''}${supplied ?? ''}`
    : (supplied ?? held)
}
