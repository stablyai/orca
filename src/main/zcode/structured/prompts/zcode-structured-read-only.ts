import {
  LOOK_AROUND_REFUSAL,
  REPLY_ONLY_REFUSAL,
  type ReadOnlySessionMode
} from '../../../bots/bot-look-around-policy'

// ZCode enforces toolAllowlist at tool registration time (including disabling bundled plugin MCPs).
// Look-around keeps read-only tools without shell; tidy-up (reply-only) gets no tools at all.
const LOOK_AROUND_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep']

export function zcodeReadOnlyToolAllowlist(mode: ReadOnlySessionMode): string[] {
  return mode === 'look-around' ? [...LOOK_AROUND_TOOLS] : []
}

export function zcodeReadOnlyAnswer(
  method: string,
  mode: ReadOnlySessionMode
): Record<string, unknown> | null {
  const reason = mode === 'look-around' ? LOOK_AROUND_REFUSAL : REPLY_ONLY_REFUSAL
  switch (method) {
    case 'interaction/requestPermission':
      return { decision: 'deny', reason }
    case 'interaction/requestUserInput':
      return { action: 'decline', reason }
    default:
      return null
  }
}
