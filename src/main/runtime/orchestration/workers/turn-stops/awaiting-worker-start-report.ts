import { conversationRecordReader } from '../../addressing/session-lineage/structured-session-lineage'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  publishChatTabInBackground,
  type ChatTabPublishing
} from '../../../session-tabs/chat/background-chat-tab-publication'
import { sessionTabPlaceCheck } from '../../mailbox/routing/structured-session-mail-address'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { parseDispatchBriefContext } from '../../db/dispatch-context/dispatch-brief'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeHostPart } from '../../../construction/runtime-host-part'
import type { ChatHostRuntime } from '../../../session-tabs/chat/structured-chat-host-contract'
import type { AgentMailPart } from '../../mailbox/agent-mail-part'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerDispatchRow } from '../../db/orchestration-records'
import { redactWorkerTerminalView } from '../../terminal-authority/views/worker-terminal-redaction'
import { observeWorker } from './worker-presence-report'
import {
  chatStartBeforeBrief,
  settleRestartCutWorkerStart
} from '../../db/worker-dispatch/restart-cut-worker-start'
import { isFencedByStop } from '../../db/worker-dispatch/worker-stop-turn-proof'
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

/** The worker's last screen lines for a report, with any capability redacted; undefined when unreadable. */
export function readWorkerStartScreen(
  queries: Pick<TerminalQueriesPart, 'readTerminal'>,
  handle: string
): Promise<string | undefined> {
  return Promise.resolve()
    .then(() => queries.readTerminal(handle, { screen: true, limit: 15 }))
    .then((view) => {
      const { tail, draft } = redactWorkerTerminalView(view)
      // A held paste shows as a bare prompt; the composer's draft says what waits there.
      return [...tail, ...(draft ? [`Text waiting in its prompt: ${draft}`] : [])].join('\n')
    })
    .catch(() => undefined)
}

/** Told once per Dispatch, whichever screens follow: the coordinator only needs to fetch a person. */
export async function reportBlockedWorkerStart(
  runtime: {
    parts: {
      mail: Pick<AgentMailPart, 'notifyMessageArrived'>
      queries: Pick<TerminalQueriesPart, 'readTerminal'>
    }
  },
  db: OrchestrationDb,
  dispatchId: string,
  handle: string,
  reason: RuntimeTerminalWaitBlockedReason,
  readyBy: number | undefined
): Promise<void> {
  const screen = await readWorkerStartScreen(runtime.parts.queries, handle)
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
      notify: (to, type) => runtime.parts.mail.notifyMessageArrived(to, type)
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
  runtime: StructuredChatCloseRuntime & {
    parts: { host: Pick<RuntimeHostPart, 'getRuntimeId'>; chats: ChatTabPublishing }
  },
  mail: Pick<AgentMailPart, 'notifyMessageArrived'>
): WorkerDispatchRow | undefined {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const runtimeId = runtime.parts.host.getRuntimeId()
  const cut = worker?.state === 'starting' && worker.runtime_epoch !== runtimeId
  if (cut && worker.agent_terminal_handle) {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (
      dispatch?.brief_fetched_at &&
      dispatch.status === 'pending' &&
      parseDispatchBriefContext(dispatch.brief_context)?.briefOnResume
    ) {
      return db.workerDispatches.markWorkerDispatchReady(dispatchId)
    }
  }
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
      (handle, type) => mail.notifyMessageArrived(handle, type),
      chatBeforeBrief
        ? "Orca restarted after attaching the worker's chat and before sending this task's brief."
        : 'Orca restarted before this worker had a terminal or chat, so its agent never started.'
    )
  }
  if (cut && worker.stage === 'dispatch_input' && dispatchFollowsUp(db, dispatchId)) {
    showCutReopenedChat(worker, runtime, db)
  }
  if (!worker || !isWorkerAwaitingAgent(worker) || worker.runtime_epoch === runtimeId) {
    return settleRestartCutWorkerStart(db, dispatchId, runtimeId)
  }
  const failed = db.workerDispatches.failWorkerStart(
    dispatchId,
    'agent_readiness',
    worker.setup_state === 'running'
      ? 'Orca restarted while its Setup was still running, so it never sent its brief.'
      : 'Orca restarted before the agent took its brief.'
  )
  closeCutStructuredWorkerSession(worker, runtime)
  reportNeverReadyWorkerStart(db, failed, undefined, (handle, type) =>
    mail.notifyMessageArrived(handle, type)
  )
  return failed
}

const dispatchFollowsUp = (db: OrchestrationDb, dispatchId: string): boolean =>
  Boolean(db.dispatches.getDispatchContextById(dispatchId)?.follow_up_of_dispatch_id)

/** The restart came before a reopened chat got its tab, and the chat may have its task: show it. */
function showCutReopenedChat(
  worker: WorkerDispatchRow,
  runtime: StructuredChatCloseRuntime & { parts: { chats: ChatTabPublishing } },
  db: OrchestrationDb
): void {
  const identity = resolveStructuredWorkerIdentity(worker.agent_terminal_handle ?? '', db)
  if (!identity) {
    return
  }
  void runtime.parts.chatHost
    .ensureStructuredAgentSessionHost()
    .then(async () => {
      const host = getStructuredAgentSessionHost()
      const running = structuredWorkerSession(identity)
      if (!host || running.kind !== 'here') {
        return
      }
      await host.reads.revealSession(running.sessionId)
      // A stop during that read closes the chat for good, so its tab must stay closed.
      const stopped = isFencedByStop(db.workerDispatches.getWorkerDispatch(worker.dispatch_id))
      const place = sessionTabPlaceCheck(conversationRecordReader(host.deps.store))
      if (!stopped && place(running.sessionId) === 'closed') {
        await publishChatTabInBackground(runtime.parts.chats, host, running.sessionId)
      }
    })
    .catch((error: unknown) => {
      console.warn(
        '[orchestration] a restart-cut worker chat got no tab',
        identity.sessionId,
        error
      )
    })
}

/** A cut structured start's chat would wait idle with no task: close it, as a failed start does. */
function closeCutStructuredWorkerSession(
  worker: WorkerDispatchRow,
  runtime: StructuredChatCloseRuntime
): void {
  if (!isStructuredWorkerHandle(worker.agent_terminal_handle)) {
    return
  }
  const sessionId = structuredWorkerSessionId(worker.effects)
  if (!sessionId) {
    return
  }
  void runtime.parts.chatHost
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

type StructuredChatCloseRuntime = ChatHostRuntime & StructuredSessionSurfaceRuntime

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
