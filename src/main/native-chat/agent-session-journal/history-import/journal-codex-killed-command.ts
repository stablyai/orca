import type { codexRolloutItem } from '../../../codex/history/rollouts/codex-rollout-item-projection'

type CodexRolloutItem = NonNullable<ReturnType<typeof codexRolloutItem>>

/** Where and when the user last interrupted a turn. */
export type CodexInterruptMark = { at: number; position: number; turnKey: string }

export const isKilledCodexCommand = (item: CodexRolloutItem): boolean =>
  item.status === 'failed' && item.exitCode === -1

/** A background command the user's interrupt killed: it ran across the interrupt and ended after it. */
export function wasKilledByCodexInterrupt(
  item: CodexRolloutItem,
  interval: CodexInterruptMark | null,
  firstTerminal: number | undefined,
  start: number | undefined,
  end: number | undefined
): boolean {
  return (
    item.type === 'commandExecution' &&
    item.source === 'unifiedExecStartup' &&
    typeof item.processId === 'string' &&
    item.processId.length > 0 &&
    isKilledCodexCommand(item) &&
    interval !== null &&
    firstTerminal !== undefined &&
    firstTerminal > interval.position &&
    start !== undefined &&
    end !== undefined &&
    start <= interval.at &&
    interval.at <= end
  )
}
