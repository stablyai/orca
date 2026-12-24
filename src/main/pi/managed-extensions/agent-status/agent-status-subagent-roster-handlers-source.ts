import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'

// In-process child sessions run the factory too; only the pane's own session may handle its children.
export const handlerReplacementLines = [
  '  const replacesHandlers = isOmpRuntime() || !lifecycleState.onEvent || lifecycleState.onEvent === lifecycleState.shutdownOwner || !!lifecycleState.detachFallback',
  '  if (replacesHandlers) delete lifecycleState.shutdownOwner',
  '  lifecycleState.detachFallback?.()'
]

export function takeRosterHandlersLines(kind: PiAgentKind, managed: boolean): string[] {
  return [
    '  function takeRosterHandlers(): void {',
    '    Object.assign(lifecycleState, { onEvent, onRunnerExit, onRunnerExitSettled })',
    '  }',
    kind === 'pi' ? '  if (replacesHandlers) takeRosterHandlers()' : '  takeRosterHandlers()',
    // Older builds never recorded their shutdown owner, so a reload must take over here.
    ...(kind === 'pi' && managed ? ["  onStatus('session_start', takeRosterHandlers)"] : [])
  ]
}

export function managedSubscriptions(): string[] {
  return [
    // Replaced Pi registrations lose their subscriptions; subscribe once per bus.
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__orcaPiSubagentsHeard && !busRoster?.listener) {',
    '    piEventBus.__orcaPiSubagentsHeard = true',
    "    piEventBus.on('task:subagent:lifecycle', (event: unknown) => lifecycleState.onEvent?.(event))",
    "    piEventBus.on('subagent:async-started', (event: unknown) => lifecycleState.onEvent?.(event, 'started'))",
    "    piEventBus.on('subagent:async-complete', (event: unknown) => lifecycleState.onEvent?.(event, 'completed'))",
    '    forwardSubagentsFamily((name, handler) => piEventBus.on?.(name, handler), (event, status) => lifecycleState.onEvent?.(event, status))',
    '  }',
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__orcaPiRunnerExitsHeard && !busRoster?.runnerExitListener) {',
    '    piEventBus.__orcaPiRunnerExitsHeard = true',
    "    piEventBus.on('subagent:process-terminal', (event: unknown) => lifecycleState.onRunnerExit?.(event))",
    '  }'
  ]
}
