import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from './client'

type UnseenTerminalCleanupProps = EventProps<'unseen_terminal_cleanup'>
export type UnseenTerminalCleanupOutcome = UnseenTerminalCleanupProps['outcome']

/** Once per pass that found live terminals no window shows; a normal start sends nothing. */
export function trackUnseenTerminalCleanup(
  missing: UnseenTerminalCleanupProps['missing'],
  outcome: UnseenTerminalCleanupOutcome
): void {
  track('unseen_terminal_cleanup', { missing, outcome })
}
