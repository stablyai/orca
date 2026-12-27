import type {
  RuntimeTerminalRowMetadata,
  RuntimeTerminalWaitBlockedReason
} from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerDispatchRow } from '../../db/orchestration-records'
import { redactWorkerTerminalView } from '../../terminal-authority/views/worker-terminal-redaction'
import { observeWorker } from './worker-presence-report'
import {
  chatStartBeforeBrief,
  settleRestartCutWorkerStart
} from '../../db/worker-dispatch/restart-cut-worker-start'
import { isWorkerAwaitingAgent } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import { reportFailedWorkerStart } from './failed-worker-start-report'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import {
  closeStructuredAgentSessionChild,
  type StructuredSessionSurfaceRuntime
} from '../../../agent-session/lifecycle/structured-agent-session-close'

export const START_BLOCKED_FENCE = 'start-blocked'

const BLOCKED_SCREENS: Record<RuntimeTerminalWaitBlockedReason, string> = {
  'codex-update-prompt': 'an update prompt',
  'agent-update-prompt': 'an update prompt',
  'codex-trust-workspace': 'a workspace trust prompt',
  'agent-trust-workspace': 'a workspace trust prompt',
  'codex-cwd-prompt': 'a working-directory prompt',
  'agent-cwd-prompt': 'a working-directory prompt',
  'codex-model-migration-prompt': 'a model-change notice',
  'codex-hooks-review-prompt': 'a hooks review prompt',
  'agent-hooks-review-prompt': 'a hooks review prompt',
  'codex-interactive-prompt': 'a prompt',
  'agent-interactive-prompt': 'a prompt',
  'agent-approval-prompt': 'an approval prompt',
  'agent-sign-in-prompt': 'a sign-in screen',
  'agent-startup-menu-prompt': 'a startup menu',
  'agent-unexpected-composer-text': 'unexpected text in its composer'
}

// Diagnostics name Copilot too. Look for an argument or a flag before treating one as another echo.
const COPILOT_LAUNCH =
  /(?:['"]copilot(?:\.exe)?['"]|(?<!['"])\bcopilot(?:\.exe)?['"]?)\s+(?:['"]|--)|['"]--|--context|--secret-env-vars\b/i

// A cut-off command can lose even the space before the first operand at a wrap.
const COPILOT_COMMAND_PREFIX = /(?:^|[>$%#]\s*)copilot(?!\s*:)|[/\\]copilot(?:\.exe)?[ \t]+\S/i

function hasCopilotLaunch(rows: string[]): boolean {
  return COPILOT_LAUNCH.test(rows.join('')) || COPILOT_LAUNCH.test(rows.join('\n'))
}

// Orca quotes each argument and inserts the pair last, or immediately before the quoted --.
function afterCopilotLaunch(rows: string[], metadata?: RuntimeTerminalRowMetadata[]): number {
  let prefix = ''
  const start =
    rows.findIndex((row) => {
      prefix += row
      return /(['"])--context\1\s*\1(?:default|long_context)\1\s*$/.test(prefix)
    }) + 1
  if (!start || metadata?.[start]?.wrapped || /['"]--['"]/.test(prefix)) {
    return rows.length
  }
  const rest = rows.slice(start)
  const continuation = /^\s*(?:-|['"](?!copilot['"]\s))/i.test(rest.join(''))
  return continuation || hasCopilotLaunch(rest) ? rows.length : start
}

// Match whole diagnostic lines. A generic "error:" prefix can also precede a copied command.
function isCopilotDiagnostic(line: string): boolean {
  const message = line.replace(/^(?:copilot\s*:\s*)?(?:error:\s*)?/i, '')
  const context = /^--context (?:default|long_context) (.+)$/.exec(message)
  if (context) {
    return (
      /^requires Copilot (?:Pro\+?|Business|Enterprise)[.!]?$/.test(context[1]) ||
      /^is (?:not supported|unsupported|invalid)(?: (?:by|for) (?:this model|[a-z][a-z.-]*-\d[\d.]*(?:-mini|-nano|-pro|-codex)?))?[.!]?$/.test(
        context[1]
      )
    )
  }
  return (
    /^(?:the term )?(['"`]?)copilot\1 is not recognized(?: as (?:the|a) name of a cmdlet(?:, function, script file, or (?:operable|executable) program)?)?\.?$/i.test(
      message
    ) ||
    /^option ['"]--context <[a-z-]+>['"] argument ['"](?:default|long_context)['"] is invalid(?:\. Allowed choices are (?:default|long_context)(?:, (?:default|long_context))*)?\.?$/i.test(
      message
    ) ||
    /^(?:unknown|unrecognized|invalid) option (?:['"]--[a-z0-9-]+['"]|--context)$/i.test(message) ||
    /^option ['"]--[a-z-]+(?: (?:[a-z]|<[a-z-]+>))?['"] cannot be used with option ['"]--[a-z-]+['"]$/.test(
      message
    ) ||
    /^model [a-z][a-z.-]*-\d[\w.-]* does not support --context (?:default|long_context)[.!]?$/.test(
      message
    ) ||
    /^(?:ready|(?:please )?sign in with \/login(?: to use (?:GitHub )?Copilot)?|(?:later: )?copilot --continue)[.!]?$/i.test(
      message
    )
  )
}

// With partial wrap metadata, try the longest complete diagnostic within the 15-row screen.
function copilotDiagnostics(rows: string[], outputStart: number): string | undefined {
  const diagnostics: string[] = []
  for (let start = 0; start < rows.length; start++) {
    for (let end = rows.length; end > start; end--) {
      const line = rows.slice(start, end).join('').trim()
      if (isCopilotDiagnostic(line) || (start >= outputStart && end === start + 1 && line)) {
        diagnostics.push(line)
        start = end - 1
        break
      }
    }
  }
  return diagnostics.join('\n') || undefined
}

/** The worker's last screen lines for a report, with any capability redacted; undefined when unreadable. */
export function readWorkerStartScreen(
  runtime: Pick<OrcaRuntimeService, 'readTerminal'>,
  handle: string,
  redactCopilotEcho = false
): Promise<string | undefined> {
  return Promise.resolve()
    .then(() => runtime.readTerminal(handle, { screen: true, limit: 15 }))
    .then((view) => {
      const { tail, draft } = redactWorkerTerminalView(view)
      if (redactCopilotEcho) {
        const rows = tail.map((row, i) => (view.tailRows?.[i]?.trailingSpaces ? `${row} ` : row))
        if (hasCopilotLaunch(rows) || COPILOT_COMMAND_PREFIX.test(rows.join(''))) {
          return copilotDiagnostics(rows, afterCopilotLaunch(rows, view.tailRows))
        }
        if (
          draft &&
          (COPILOT_LAUNCH.test(draft) || COPILOT_COMMAND_PREFIX.test(draft)) &&
          !isCopilotDiagnostic(draft)
        ) {
          return tail.join('\n')
        }
      }
      // A held paste shows as a bare prompt; the composer's draft says what waits there.
      return [...tail, ...(draft ? [`Text waiting in its prompt: ${draft}`] : [])].join('\n')
    })
    .catch(() => undefined)
}

/** Told once per Dispatch, whichever screens follow: the coordinator only needs to fetch a person. */
export async function reportBlockedWorkerStart(
  runtime: Pick<OrcaRuntimeService, 'readTerminal' | 'notifyMessageArrived'>,
  db: OrchestrationDb,
  dispatchId: string,
  handle: string,
  reason: RuntimeTerminalWaitBlockedReason,
  readyBy: number | undefined,
  redactCopilotEcho = false
): Promise<void> {
  const screen = await readWorkerStartScreen(runtime, handle, redactCopilotEcho)
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch || db.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'starting') {
    return
  }
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'at-rest',
      fence: START_BLOCKED_FENCE,
      legacyStopKey: START_BLOCKED_FENCE,
      rest: {
        from: handle,
        reason: 'start-blocked',
        blockedStart: { screen: BLOCKED_SCREENS[reason], readyBy },
        lastOutput: screen
      }
    },
    {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: (to, type) => runtime.notifyMessageArrived(to, type)
    }
  )
}

/** A start that failed waiting for its agent: one report, which names the Dispatch's settlement. */
export function reportNeverReadyWorkerStart(
  db: OrchestrationDb,
  worker: WorkerDispatchRow,
  screen: string | undefined,
  notify: (handle: string, messageType: string) => void
): void {
  const dispatch = db.dispatches.getDispatchContextById(worker.dispatch_id)
  if (!dispatch || worker.state !== 'failed') {
    return
  }
  const settled =
    dispatch.status === 'failed' || dispatch.status === 'circuit_broken'
      ? dispatch.status
      : undefined
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'gone',
      fence: 'start',
      legacyStopKey: 'gone',
      gone: {
        from: worker.agent_terminal_handle ?? `dispatch:${dispatch.id}`,
        reason: 'never-ready',
        cause: worker.last_error ?? undefined,
        lastOutput: screen
      },
      settle: () => settled
    },
    { getDb: () => db, isWaitingForMail: () => false, notify }
  )
}

/** A start an earlier runtime left settles now, as its receipt would have. One still waiting on its agent
 *  had typed nothing and its wait died with that runtime, so it fails with the never-ready report. */
export function settleRestartCutStart(
  db: OrchestrationDb,
  dispatchId: string,
  runtime: Pick<OrcaRuntimeService, 'getRuntimeId' | 'notifyMessageArrived'> &
    Partial<StructuredChatCloseRuntime>
): WorkerDispatchRow | undefined {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const runtimeId = runtime.getRuntimeId()
  const cut = worker?.state === 'starting' && worker.runtime_epoch !== runtimeId
  // Older writers could submit while still at authority_attached.
  const chatBeforeBrief = cut && chatStartBeforeBrief(worker)
  if (
    cut &&
    (!worker.agent_terminal_handle || chatBeforeBrief) &&
    !db.federatedDispatches.getFederatedDispatch(dispatchId)
  ) {
    return reportFailedWorkerStart(
      db,
      worker,
      (handle, type) => runtime.notifyMessageArrived(handle, type),
      chatBeforeBrief
        ? "Orca restarted after attaching the worker's chat and before sending this task's brief."
        : 'Orca restarted before this worker had a terminal or chat, so its agent never started.'
    )
  }
  if (!worker || !isWorkerAwaitingAgent(worker) || worker.runtime_epoch === runtimeId) {
    return settleRestartCutWorkerStart(db, dispatchId, runtimeId)
  }
  const failed = db.workerDispatches.failWorkerStart(
    dispatchId,
    'agent_readiness',
    worker.setup_state === 'running'
      ? 'Orca restarted while its Setup was still running, so it never sent its brief.'
      : 'Orca restarted while it waited for its agent, so it never typed its brief.'
  )
  closeCutStructuredWorkerSession(worker, runtime)
  reportNeverReadyWorkerStart(db, failed, undefined, (handle, type) =>
    runtime.notifyMessageArrived(handle, type)
  )
  return failed
}

/** A cut structured start's chat would wait idle with no task: close it, as a failed start does. */
function closeCutStructuredWorkerSession(
  worker: WorkerDispatchRow,
  runtime: Partial<StructuredChatCloseRuntime>
): void {
  if (!isStructuredWorkerHandle(worker.agent_terminal_handle) || !canCloseStructuredChat(runtime)) {
    return
  }
  const sessionId = structuredWorkerSessionId(worker.effects)
  if (!sessionId) {
    return
  }
  void runtime
    .ensureStructuredAgentSessionHost()
    .then(() =>
      closeStructuredAgentSessionChild(sessionId, { evictedBy: 'worker-restart-cut', runtime })
    )
    .then((outcome) => {
      if (!outcome.stopped) {
        console.warn('[orchestration] a restart-cut worker chat stayed open', sessionId, outcome)
      }
    })
    .catch((error: unknown) => {
      console.warn('[orchestration] closing a restart-cut worker chat failed', sessionId, error)
    })
}

type StructuredChatCloseRuntime = Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'> &
  StructuredSessionSurfaceRuntime

function canCloseStructuredChat(
  runtime: Partial<StructuredChatCloseRuntime>
): runtime is StructuredChatCloseRuntime {
  return (
    typeof runtime.ensureStructuredAgentSessionHost === 'function' &&
    typeof runtime.retireStructuredAgentSessionTabFromSnapshot === 'function'
  )
}

function structuredWorkerSessionId(effects: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(effects)
    if (!Array.isArray(parsed)) {
      return undefined
    }
    for (const effect of parsed) {
      if (
        typeof effect === 'object' &&
        effect !== null &&
        'sessionId' in effect &&
        typeof effect.sessionId === 'string'
      ) {
        return effect.sessionId
      }
    }
  } catch {
    // Unreadable effects name no session; the start still fails.
  }
  return undefined
}
