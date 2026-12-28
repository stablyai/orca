import { EXACT_NODE_ENTRYPOINT_IDENTITIES } from '#shared/agent-status/process/agent-node-entrypoint-identities'
import { getOmpModelCommandSourceLines } from './omp-model-command-source'
import { getPiPrefillHandlerSourceLines } from '../prefill-extension-source'
import { getAgentStatusInputRedactionSourceLines } from './agent-status-input-redaction-source'
import { getPiAgentStatusToolHandlersSourceLines } from './agent-status-tool-handlers-source'
import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { getOmpSessionOwnerHandlerSourceLines } from './omp-session-status-owner-source'
import { getOmpPlanReviewHandlerSourceLines } from './omp-plan-review-source'
import { getPiAgentStatusUiPromptHandlerSourceLines } from './agent-status-ui-prompt-source'
import { getPiAgentStatusCompactionHandlerSourceLines } from './agent-status-compaction-source'
import { getPiHeldTurnEndHandlerSourceLines } from './agent-status-held-turn-end-source'
import {
  drainExitedSubagentsLine,
  getPiSubagentRosterEventSourceLines,
  getPiSubagentRosterSetupSourceLines
} from './agent-status-subagent-roster-source'
import {
  getPiChatRosterHandlerSourceLines,
  getAgentStatusRunCloseOutSourceLines,
  getAgentStatusSessionBoundaryHandlerSourceLines
} from './agent-status-session-boundary-source'

export function getPiAgentStatusHandlerSourceLines(kind: PiAgentKind, managed = true): string[] {
  const statusOnly = (...lines: string[]): string[] => (managed ? lines : [])
  const piOnly = (...lines: string[]): string[] => (kind === 'pi' ? lines : [])
  // OMP's session_start has no reason and replays to late-loaded extensions, so only a pane with no run yet is at rest.
  const ompRunStarted = 'lifecycleState.runGeneration > 0 || lifecycleState.waiting'
  const sessionStartHandlerPrefix =
    kind !== 'omp'
      ? [
          "  onStatus('session_start', (event, ctx) => {",
          '    updateSessionMetadata(ctx)',
          ...statusOnly('    updateRuntimeOmpSessionMetadata(ctx)'),
          ...piOnly(
            ...statusOnly('    piUiPromptDepth = 0', '    watchComposerDraft(ctx)'),
            '    captureNativeChatUi(ctx)'
          ),
          ...statusOnly('    syncHeldTurnRepostCheck()'),
          '    // Reload replaces registration without ending the turn; preserve status and unread state.',
          "    if (event.reason === 'reload') return",
          ...statusOnly(
            `    if (isOmpRuntime() && (${ompRunStarted})) return`,
            '    clearToolCallInputState()',
            "    post('session_start', isOmpRuntime() ? ompUnwrittenSessionFields(lifecycleState) : {})"
          ),
          ...piOnly(
            ...statusOnly('    clearReplyFinish()'),
            '    restoreParkedSubagents()',
            // session_start reports idle; restore busy status while children still own the run.
            ...statusOnly("    if (lifecycleState.waiting) post('agent_start')")
          )
        ]
      : [
          // Publish identity and the model switch command before the first prompt (#26191).
          "  onStatus('session_start', (_event, ctx) => {",
          '    updateRuntimeOmpSessionMetadata(ctx)',
          `    if (${ompRunStarted}) return`,
          "    post('session_start', ompUnwrittenSessionFields(lifecycleState))"
        ]
  const sessionStartHandler = [...sessionStartHandlerPrefix, '  })', '']
  if (!managed) {
    return getPiChatRosterHandlerSourceLines(sessionStartHandler)
  }

  // OMP writes its session file with the first reply; before a run starts, the path cannot be resumed.
  const ompUnwrittenSessionFieldsSourceLines = [
    'function ompUnwrittenSessionFields(run: { runGeneration?: number; waiting: boolean }): Record<string, unknown> {',
    '  // A started run already published this session; dropping it mid-turn would lose its resume link.',
    '  if ((run.runGeneration ?? 0) > 0 || run.waiting) return {}',
    '  const file = getPostSessionMetadata(true).session_file',
    '  try {',
    "    if (typeof file === 'string' && require('fs').existsSync(file)) return {}",
    '  } catch {}',
    '  return { session_id: undefined, session_file: undefined }',
    '}',
    ''
  ]

  // OMP switches in-process, so every post needs current session identity.
  const ctxParam = ', ctx'
  const bareCtxParams = '_event, ctx'
  const captureSessionMetadata = ['    updateRuntimeOmpSessionMetadata(ctx)']
  // OMP auto-learn runs capture tools after agent_end with no agent_start; they must not reopen a done pane.
  const skipOmpToolOutsideTurn = ['    if (isOmpRuntime() && !isTurnInFlight()) return']
  const runtimeGuard =
    kind === 'prime-agent'
      ? [
          '  // Prime loads this in frontend and daemon; only the event-emitting daemon reports.',
          '  if (!process.env.PRIME_AGENT_INTERNAL_DAEMON_WORKER) return'
        ]
      : [
          // A shared home can auto-load a second copy alongside OMP's explicit --extension.
          '  const ompPath = process.env.ORCA_OMP_STATUS_EXTENSION',
          "  const explicitOmp = ompPath && process.argv.some((arg, i) => arg === '--extension' && process.argv[i + 1] === ompPath)",
          "  if (explicitOmp && typeof __filename === 'string' && __filename !== ompPath) {",
          '    try {',
          "      const { realpathSync } = require('fs')",
          '      if (realpathSync(__filename) !== realpathSync(ompPath)) return',
          '    } catch {}',
          '  }',
          ...(kind === 'omp'
            ? [
                // Older OMP installs in PI_CODING_AGENT_DIR must stay silent when Pi loads them.
                '  if (!explicitOmp) {',
                '    const names = [process.title, process.argv[1], process.execPath].map(processName)',
                '    if (names.some(name => /^pi(?:\\.[cm]?js|\\.exe)?$/.test(name))) return',
                "    const script = (process.argv[1] || '').replaceAll('\\\\', '/').toLowerCase()",
                ...EXACT_NODE_ENTRYPOINT_IDENTITIES.filter(({ agent }) => agent === 'pi').map(
                  ({ pattern }) => `    if (${pattern}.test(script)) return`
                ),
                '  }'
              ]
            : [])
        ]
  const ownerEnv = kind === 'prime-agent' ? 'ORCA_PRIME_AGENT_STATUS_OWNED' : 'ORCA_PI_STATUS_OWNED'

  // OMP emits permission-wait lifecycle only with listeners; Prime has no such runtime.
  const approvalHandlers =
    kind === 'prime-agent'
      ? []
      : [
          `  onStatus('tool_approval_requested', (event${ctxParam}) => {`,
          ...captureSessionMetadata,
          '    if (!isOmpRuntime()) return',
          "    post('tool_approval_requested', {",
          '      tool_name: event.toolName,',
          '      reason: event.reason,',
          '      approval_mode: event.approvalMode,',
          '    })',
          '  })',
          '',
          `  onStatus('tool_approval_resolved', (event${ctxParam}) => {`,
          ...captureSessionMetadata,
          '    if (!isOmpRuntime()) return',
          // Auto-learn capture approvals resolve after agent_end, and no later end returns the pane to done.
          "    post('tool_approval_resolved', {",
          '      tool_name: event.toolName,',
          '      approved: event.approved,',
          '      is_idle: !isTurnInFlight() && !isHeldByChildren(),',
          '    })',
          '  })',
          ''
        ]

  // OMP wraps Pi, so future Pi model_select events can report between-turn switches.
  const modelSelectHandler =
    kind === 'prime-agent'
      ? []
      : [
          `  pi.on('model_select', (event${ctxParam}) => {`,
          ...captureSessionMetadata,
          '    if (!isOmpRuntime()) return',
          '    updateModelMetadata(event)',
          "    post('model_select', ompUnwrittenSessionFields(lifecycleState))",
          '  })',
          ''
        ]

  return [
    ...getAgentStatusInputRedactionSourceLines(),
    '// Preview only assistant text; reasoning and tool parts have separate surfaces.',
    'function extractAssistantText(message: unknown): string {',
    "  if (!message || typeof message !== 'object') return ''",
    '  const content = (message as { content?: unknown }).content',
    "  if (typeof content === 'string') return content",
    "  if (!Array.isArray(content)) return ''",
    "  let out = ''",
    '  for (const part of content) {',
    "    if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {",
    '      const text = (part as { text?: unknown }).text',
    "      if (typeof text === 'string') out += text",
    '    }',
    '  }',
    '  return out',
    '}',
    '',
    '// Reclaim inherited dead owner PIDs only on ESRCH; all other probe results must suppress duplicate reporting.',
    'function isStatusOwnerAlive(pid: string): boolean {',
    '  const parsed = Number(pid)',
    '  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 0x7fffffff) return false',
    "  if (typeof process.kill !== 'function') return true",
    '  try {',
    '    process.kill(parsed, 0)',
    '    return true',
    '  } catch (err: unknown) {',
    "    return (err as { code?: string } | null)?.code !== 'ESRCH'",
    '  }',
    '}',
    '',
    ...ompUnwrittenSessionFieldsSourceLines,
    '// Inherited pane identity permits only the lead process; PID equality retains in-process reloads.',
    'export default function (pi): void {',
    ...(kind === 'pi'
      ? [
          // Plain Pi exits at factory entry; Orca native chat has no pane key and still needs the child roster.
          '  const rosterOnly = !process.env.ORCA_PANE_KEY',
          '  if (rosterOnly && !(process.env.ORCA_STRUCTURED_SESSION && !isOmpRuntime())) return',
          '  const post: typeof enqueueStatusPost = rosterOnly ? () => {} : enqueueStatusPost'
        ]
      : ['  if (!process.env.ORCA_PANE_KEY) return', '  const post = enqueueStatusPost']),
    ...runtimeGuard,
    `  const ownerPid = process.env.${ownerEnv}`,
    '  const selfPid = String(process.pid)',
    '  if (ownerPid && ownerPid !== selfPid && isStatusOwnerAlive(ownerPid)) return',
    `  process.env.${ownerEnv} = selfPid`,
    `  ${kind === 'pi' ? 'if (!rosterOnly) ' : ''}initPostQueue()`,
    ...getPiSubagentRosterSetupSourceLines(kind),
    ...getOmpSessionOwnerHandlerSourceLines(kind),
    ...getAgentStatusSessionBoundaryHandlerSourceLines(kind),
    ...getOmpModelCommandSourceLines(),
    ...sessionStartHandler,
    ...(kind === 'omp' ? getPiPrefillHandlerSourceLines('omp', true) : []),
    `  onStatus('before_agent_start', (event${ctxParam}) => {`,
    ...captureSessionMetadata,
    ...(kind === 'pi'
      ? ["    piUserTurnPending = event?.messageType !== 'custom' && !piInputFromExtension"]
      : []),
    "    post('before_agent_start', { prompt: event.prompt ?? '' })",
    '  })',
    '',
    `  onStatus('agent_start', (${bareCtxParams}) => {`,
    ...captureSessionMetadata,
    '    clearPendingAgentEndCheck()',
    '    lifecycleState.waiting = false',
    '    lifecycleState.runGeneration += 1',
    // Turn start proves no input-holding modal remains; recover missing dialog-close events.
    ...(kind === 'pi'
      ? [
          '    piUiPromptDepth = 0',
          '    piTurnInFlight = true',
          '    clearReplyFinish()',
          '    rememberUserTurnPriorChildren()'
        ]
      : []),
    "    post('agent_start')",
    '  })',
    '',
    ...getPiAgentStatusToolHandlersSourceLines(
      ctxParam,
      captureSessionMetadata,
      skipOmpToolOutsideTurn
    ),
    ...approvalHandlers,
    ...(kind === 'prime-agent' ? [] : getOmpPlanReviewHandlerSourceLines()),
    ...getPiAgentStatusUiPromptHandlerSourceLines(kind),
    ...getPiAgentStatusCompactionHandlerSourceLines(kind),
    ...getPiHeldTurnEndHandlerSourceLines(kind),
    ...modelSelectHandler,
    '  // message_end finalizes preview text before agent_end, so dashboards see the latest reply sooner.',
    `  onStatus('message_end', (event${ctxParam}) => {`,
    ...captureSessionMetadata,
    "    if (event.message?.role !== 'assistant') return",
    '    const text = extractAssistantText(event.message)',
    '    if (!text) return',
    "    post('message_end', { role: 'assistant', text })",
    '  })',
    '',
    '  // Modern Pi stays busy through retry/compaction; OMP willContinue bypasses this legacy-idle recheck.',
    '  const AGENT_END_IDLE_RECHECK_MS = 25',
    '  const AGENT_END_IDLE_RECHECK_MAX_MS = 250',
    '  let agentSettledSupported = false',
    '  let agentEndIdleRecheckMs = AGENT_END_IDLE_RECHECK_MS',
    '  let pendingAgentEndCheck: ReturnType<typeof setTimeout> | null = null',
    '  let pendingAgentEndContext: { isIdle: () => boolean } | null = null',
    '',
    '  function clearPendingAgentEndCheck(): void {',
    '    if (pendingAgentEndCheck !== null) clearTimeout(pendingAgentEndCheck)',
    '    pendingAgentEndCheck = null',
    '    pendingAgentEndContext = null',
    '  }',
    ...getPiSubagentRosterEventSourceLines(kind),
    '  function isTurnInFlight(): boolean {',
    '    return lifecycleState.runGeneration !== lifecycleState.endedRunGeneration',
    '  }',
    '',
    '  function postAgentEndOnce(final = false): boolean {',
    drainExitedSubagentsLine,
    '    if (isHeldByChildren()) {',
    '      lifecycleState.waiting = true',
    ...(kind === 'pi' ? ['      postHeldTurnEnd()'] : []),
    '      return false',
    '    }',
    '    lifecycleState.waiting = false',
    '    if (lifecycleState.completionPostedGeneration === lifecycleState.endedRunGeneration) return false',
    '    lifecycleState.completionPostedGeneration = lifecycleState.endedRunGeneration',
    '    clearToolCallInputState()',
    // Separate from completion generation: a fresh pane without a turn is idle.
    ...(kind === 'pi' ? ['    piTurnInFlight = false'] : []),
    // Session boundary is not successful completion; record it quietly.
    ...(kind === 'pi'
      ? [
          '    const replyFields = takeCompletedReplyFields()',
          "    post('agent_end', final ? { session_boundary: true } : replyFields, final)"
        ]
      : ["    post('agent_end', final ? { session_boundary: true } : {}, final)"]),
    '    return true',
    '  }',
    '',
    ...getAgentStatusRunCloseOutSourceLines(kind),
    '  function checkPendingAgentEnd(): void {',
    '    pendingAgentEndCheck = null',
    '    const ctx = pendingAgentEndContext',
    '    if (!ctx || agentSettledSupported || lifecycleState.completionPostedGeneration === lifecycleState.endedRunGeneration) {',
    '      pendingAgentEndContext = null',
    '      return',
    '    }',
    '    try {',
    '      if (ctx.isIdle()) {',
    '        pendingAgentEndContext = null',
    '        postAgentEndOnce()',
    '        return',
    '      }',
    '    } catch {',
    '      pendingAgentEndContext = null',
    '      return',
    '    }',
    '    pendingAgentEndCheck = setTimeout(checkPendingAgentEnd, agentEndIdleRecheckMs)',
    "    if (typeof pendingAgentEndCheck.unref === 'function') pendingAgentEndCheck.unref()",
    '    agentEndIdleRecheckMs = Math.min(agentEndIdleRecheckMs * 2, AGENT_END_IDLE_RECHECK_MAX_MS)',
    '  }',
    '',
    `  onStatus('agent_settled', (${bareCtxParams}) => {`,
    ...captureSessionMetadata,
    '    agentSettledSupported = true',
    '    clearPendingAgentEndCheck()',
    '    postAgentEndOnce()',
    '  })',
    '',
    "  onStatus('agent_end', (event, ctx) => {",
    ...captureSessionMetadata,
    '    if (event?.willContinue === true) {',
    '      clearPendingAgentEndCheck()',
    '      return',
    '    }',
    '    lifecycleState.endedRunGeneration = lifecycleState.runGeneration',
    ...(kind === 'pi' ? ['    recordReplyFinish(event)'] : []),
    '    if (isOmpRuntime()) {',
    '      const prunedVisible = forgetFinishedOmpSubagents(ctx)',
    '      if (!postAgentEndOnce() && prunedVisible) postSubagentsUpdate()',
    '      return',
    '    }',
    '    if (agentSettledSupported) return',
    "    if (!ctx || typeof ctx.isIdle !== 'function') {",
    '      postAgentEndOnce()',
    '      return',
    '    }',
    '    clearPendingAgentEndCheck()',
    '    agentEndIdleRecheckMs = AGENT_END_IDLE_RECHECK_MS',
    '    pendingAgentEndContext = ctx',
    '    pendingAgentEndCheck = setTimeout(checkPendingAgentEnd, 0)',
    "    if (typeof pendingAgentEndCheck.unref === 'function') pendingAgentEndCheck.unref()",
    '  })',
    '}',
    ''
  ]
}
