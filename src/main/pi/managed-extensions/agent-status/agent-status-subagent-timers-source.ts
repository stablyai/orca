import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'

export function runTimers(
  kind: PiAgentKind,
  statusOnly: (...lines: string[]) => string[]
): string[] {
  return [
    // Runner exit can precede self-reported completion by ~150ms; allow that path and its wake turn first.
    '  const RUNNER_EXIT_GRACE_MS = 2000',
    ...statusOnly(
      // Re-post well inside the host freshness window, so live children never look silent.
      `  const HELD_TURN_REPOST_INTERVAL_MS = ${AGENT_STATUS_STALE_AFTER_MS / 3}`,
      // Stop restating a hold whose children report nothing for a day (pi-subagents' stale-run bound); host freshness then decays it.
      '  const HELD_TURN_MAX_QUIET_MS = 24 * 60 * 60 * 1000'
    ),
    '  function clearRunnerExitCheck(): void {',
    '    if (lifecycleState.runnerExitCheck != null) clearTimeout(lifecycleState.runnerExitCheck)',
    '    lifecycleState.runnerExitCheck = null',
    '  }',
    ...statusOnly(
      '  function clearHeldTurnRepostCheck(): void {',
      '    if (lifecycleState.heldTurnRepostCheck != null) clearTimeout(lifecycleState.heldTurnRepostCheck)',
      '    lifecycleState.heldTurnRepostCheck = null',
      '  }',
      // A child-held turn posts nothing of its own, so keep restating it with the live roster.
      '  function syncHeldTurnRepostCheck(): void {',
      ...(kind === 'pi' ? ['    if (rosterOnly) return'] : []),
      '    if (!isHeldByChildren()) {',
      '      clearHeldTurnRepostCheck()',
      '      return',
      '    }',
      '    if (lifecycleState.heldTurnRepostCheck != null) return',
      '    lifecycleState.heldTurnRepostCheck = setTimeout(() => {',
      '      lifecycleState.heldTurnRepostCheck = null',
      '      if (Date.now() - (lifecycleState.lastChildEventAt ??= Date.now()) >= HELD_TURN_MAX_QUIET_MS) return',
      '      if (lifecycleState.waiting) postSubagentsUpdate()',
      '      syncHeldTurnRepostCheck()',
      '    }, HELD_TURN_REPOST_INTERVAL_MS)',
      "    if (typeof lifecycleState.heldTurnRepostCheck.unref === 'function') lifecycleState.heldTurnRepostCheck.unref()",
      '  }'
    )
  ]
}

export function runnerExitHandlers(
  kind: PiAgentKind,
  statusOnly: (...lines: string[]) => string[]
): string[] {
  return [
    // Awaited workflow children publish only runner exit, never async-complete.
    '  lifecycleState.onRunnerExitSettled = (): void => {',
    ...(kind === 'pi'
      ? [
          // Set insertion order puts the next deadline first, including across reloads.
          '    for (const id of lifecycleState.exited ?? []) {',
          '      const remaining = (subagentDetails.get(id)?.exitDeadline ?? 0) - Date.now()',
          '      if (remaining > 0) {',
          '        scheduleRunnerExitCheck(remaining)',
          '        return',
          '      }',
          '      forgetSubagent(id)',
          '    }'
        ]
      : []),
    ...statusOnly('    if (lifecycleState.waiting) postAgentEndOnce()'),
    '  }',
    '  lifecycleState.onRunnerExit = (event: unknown): void => {',
    "    const runId = event && typeof event === 'object' ? (event as { runId?: unknown }).runId : undefined",
    "    if (typeof runId !== 'string' || !lifecycleState.active.has(runId)) return",
    ...statusOnly('    lifecycleState.lastChildEventAt = Date.now()'),
    '    if (!lifecycleState.exited) lifecycleState.exited = new Set<string>()',
    ...statusOnly('    const wasVisible = isVisibleSubagent(lifecycleState, runId)'),
    ...(kind === 'pi' ? ['    publishVisibleSubagents(lifecycleState, [runId])'] : []),
    '    lifecycleState.exited.add(runId)',
    ...(kind === 'pi' ? [] : ['    nativeChatRosterChanged()']),
    ...statusOnly('    if (wasVisible) postSubagentsUpdate()'),
    ...(kind === 'pi'
      ? [
          '    const detail = subagentDetails.get(runId)',
          '    if (detail) detail.exitDeadline ??= Date.now() + RUNNER_EXIT_GRACE_MS',
          '    if (lifecycleState.runnerExitCheck == null) scheduleRunnerExitCheck(RUNNER_EXIT_GRACE_MS)',
          '  }',
          '  function scheduleRunnerExitCheck(delay: number): void {',
          ...statusOnly('    if (!lifecycleState.waiting) return')
        ]
      : ['    if (!lifecycleState.waiting) return', '    clearRunnerExitCheck()']),
    '    lifecycleState.runnerExitCheck = setTimeout(() => {',
    '      lifecycleState.runnerExitCheck = null',
    '      lifecycleState.onRunnerExitSettled?.()',
    kind === 'pi' ? '    }, delay)' : '    }, RUNNER_EXIT_GRACE_MS)',
    "    if (typeof lifecycleState.runnerExitCheck.unref === 'function') lifecycleState.runnerExitCheck.unref()",
    '  }'
  ]
}
