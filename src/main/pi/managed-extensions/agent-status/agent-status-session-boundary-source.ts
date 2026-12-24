import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'

import { getOmpSessionOwnerHandlerSourceLines } from './omp-session-status-owner-source'
import {
  getPiSubagentRosterSetupSourceLines,
  getPiSubagentRosterEventSourceLines
} from './agent-status-subagent-roster-source'

export function getPiChatRosterHandlerSourceLines(sessionStartHandler: string[]): string[] {
  return [
    'export default function (pi): void {',
    '  if (!process.env.ORCA_STRUCTURED_SESSION || !pi.events?.on) return',
    ...getPiSubagentRosterSetupSourceLines('pi', false),
    ...getPiSubagentRosterEventSourceLines('pi', false),
    '  const owner = lifecycleState.onEvent',
    '  const listen = (name: string, handle: (event: unknown) => void) => pi.events.on(name, (event: unknown) => {',
    '    if (lifecycleState.onEvent === owner) handle(event)',
    '  })',
    '  const subscriptions = [',
    "    listen('task:subagent:lifecycle', owner),",
    "    listen('subagent:async-started', event => owner(event, 'started')),",
    "    listen('subagent:async-complete', event => owner(event, 'completed')),",
    "    listen('subagent:process-terminal', event => lifecycleState.onRunnerExit?.(event)),",
    '    ...forwardSubagentsFamily(listen, owner)',
    '  ]',
    '  const detach = () => {',
    '    if (lifecycleState.detachFallback !== detach) return',
    '    delete lifecycleState.detachFallback',
    '    for (const unsubscribe of subscriptions) if (typeof unsubscribe === "function") unsubscribe()',
    '  }',
    '  lifecycleState.detachFallback = detach',
    "  pi.on('session_start', () => { if (lifecycleState.onEvent !== owner) detach() })",
    ...getOmpSessionOwnerHandlerSourceLines('pi', false),
    ...getPiSessionShutdownHandlerSourceLines(false),
    ...sessionStartHandler,
    ...getAgentStatusRunCloseOutSourceLines('pi', false),
    '}'
  ]
}

// Pi replaces registrations for session switches and reloads.
function getPiSessionShutdownHandlerSourceLines(managed = true): string[] {
  const statusOnly = (...lines: string[]): string[] => (managed ? lines : [])
  return [
    "  onStatus('session_shutdown', (event) => {",
    // The add-on stops its in-process children here; forget them before the timers clear, as that can re-arm one.
    '    for (const [id, detail] of subagentDetails) if (detail.inProcess) forgetSubagent(id)',
    ...statusOnly(
      '    clearPendingAgentEndCheck()',
      // The replacement registration re-arms on session_start, so this one never posts after it.
      '    clearHeldTurnRepostCheck()',
      '    if (isOmpRuntime()) {',
      '      clearRunnerExitCheck()',
      '      resetPostQueue()',
      '      return',
      '    }',
      // Pi can tear down dialogs without resolving their promises or sending close events.
      '    piUiPromptDepth = 0'
    ),
    ...statusOnly('    lifecycleState.shutdownOwner = lifecycleState.onEvent'),
    '    const reason = (event as { reason?: unknown } | null)?.reason',
    '    const target = (event as { targetSessionFile?: unknown } | null)?.targetSessionFile',
    // Reload/current-file resume retains session ownership and future child reports.
    "    const keepsSession = reason === 'reload' || (reason === 'resume' && typeof target === 'string' && target === sessionMetadata.session_file)",
    '    if (!keepsSession) clearRunnerExitCheck()',
    // PTY exit clears quit state; posting completion here would notify on every quit.
    "    if (keepsSession || reason === 'quit') {",
    // This queue outlives registration and could otherwise deliver stale status after its replacement.
    ...statusOnly('      resetPostQueue()'),
    '      return',
    '    }',
    // Older Pi lacks reasons; settle so orphaned children cannot hold the pane forever.
    '    closeOutRun(sessionMetadata.session_file)',
    // Child events can still arrive until Pi invalidates this registration.
    '    lifecycleState.onEvent = undefined',
    '  })',
    ''
  ]
}

export function getAgentStatusSessionBoundaryHandlerSourceLines(kind: PiAgentKind): string[] {
  return [
    ...(kind !== 'pi'
      ? [
          "  pi.on('session_shutdown', () => { resetSubagentRoster(); resetPostQueue(); clearPendingAgentEndCheck() })"
        ]
      : []),
    ...(kind !== 'prime-agent'
      ? [
          // OMP preserves registration/bus: new/branch cancel jobs, fork/resume retain their reports.
          '  const onOmpSessionChange = (event, ctx) => {',
          '    if (!isOmpRuntime()) return',
          "    if (event?.reason === 'fork' || event?.reason === 'resume') {",
          // Resume can interrupt a turn without agent_end.
          '      if (isTurnInFlight()) {',
          '        lifecycleState.endedRunGeneration = lifecycleState.runGeneration',
          '        postAgentEndOnce()',
          '      }',
          '    } else {',
          '      closeOutRun()',
          '    }',
          '    updateRuntimeOmpSessionMetadata(ctx)',
          '  }',
          "  pi.on('session_switch', onOmpSessionChange)",
          "  pi.on('session_branch', onOmpSessionChange)"
        ]
      : []),
    ...(kind === 'pi' ? getPiSessionShutdownHandlerSourceLines() : [])
  ]
}

export function getAgentStatusRunCloseOutSourceLines(kind: PiAgentKind, managed = true): string[] {
  const statusOnly = (...lines: string[]): string[] => (managed ? lines : [])
  return [
    // pi-subagents reattaches parked runs and repeats their completion after resume.
    '  function restoreParkedSubagents(): void {',
    '    const file = sessionMetadata.session_file',
    "    if (typeof file !== 'string') return",
    '    const parked = lifecycleState.parked?.get(file)',
    '    if (!parked) return',
    '    lifecycleState.parked?.delete(file)',
    '    for (const [id, detail] of parked) {',
    '      lifecycleState.active.add(id)',
    '      subagentDetails.set(id, detail)',
    '    }',
    ...(kind === 'pi'
      ? [
          '    indexInheritedChildren()',
          '    if (nativeChatUi) {',
          '      indexNativeCandidates(lifecycleState)',
          '      if (nativeChatLastLive.size || lifecycleState.nativeCandidates?.size) nativeChatRosterChanged()',
          '    }'
        ]
      : ['    nativeChatRosterChanged()']),
    ...statusOnly(
      '    if (!isHeldByChildren()) return',
      '    lifecycleState.lastChildEventAt = Date.now()',
      '    syncHeldTurnRepostCheck()',
      '    lifecycleState.waiting = true',
      '    lifecycleState.completionPostedGeneration = -1'
    ),
    '  }',
    '',
    // Shutdown can stop the last child that held a finished turn.
    ...statusOnly(
      '  function settleReleasedTurn(): void {',
      '    if (lifecycleState.waiting && !isHeldByChildren()) postAgentEndOnce(true)',
      '  }',
      ''
    ),
    // Park children under their session file for resumed completion delivery.
    '  function closeOutRun(parkUnder?: unknown): void {',
    ...statusOnly('    const unsettled = lifecycleState.waiting || isTurnInFlight()'),
    "    if (typeof parkUnder === 'string' && isHeldByChildren()) {",
    '      const parked = new Map<string, SubagentDetail>()',
    '      for (const id of lifecycleState.active) {',
    '        const detail = subagentDetails.get(id)',
    '        if (detail && !lifecycleState.exited?.has(id)) parked.set(id, detail)',
    '      }',
    '      ;(lifecycleState.parked ??= new Map()).set(parkUnder, parked)',
    '    }',
    '    resetSubagentRoster()',
    ...statusOnly(
      '    resetPostQueue()',
      '    if (!unsettled) return',
      '    lifecycleState.endedRunGeneration = lifecycleState.runGeneration',
      '    postAgentEndOnce(true)'
    ),
    '  }',
    ''
  ]
}
