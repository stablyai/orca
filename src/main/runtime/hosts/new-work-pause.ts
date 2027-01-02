import { structuredAgentSessionIdFromTabId } from '#shared/agent-session/view/structured-agent-session-tab-id'
import { onceDueAt } from '#shared/automation-once'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS } from '#shared/automations/launch/automation-precheck'
import { scheduledStartRetryDue } from '#shared/automations/scheduling/automation-start-retry'
import { errorMessage } from '#shared/errors/error-message'
import {
  NEW_WORK_PAUSED_REASON,
  NEW_WORK_REFUSED,
  newWorkPausedAt,
  type NewWorkPauseStatus,
  type NewWorkResumeResult
} from '#shared/settings/new-work-pause'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { projectAgentConversationList } from '../agent-conversations/agent-conversation-list'
import type { OrcaRuntimeService } from '../orca-runtime'
import { exposeUtcTimestamp } from '../orchestration/db/utc-timestamp'
import { structuredMailboxCustody } from '../orchestration/mailbox/routing/structured-session-mail-target'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { hasPendingOrchestrationRequests } from '../orchestration/pending-orchestration-requests'
import { listRestartOffers } from '../rpc/methods/structured-sessions/conversation/terminal-worker-restart-offer-rows'

const QUIET_CHECK_MS = 5_000
const AGENT_LIMIT = 10_000

const pausedAt = (runtime: OrcaRuntimeService) =>
  newWorkPausedAt(runtime.parts.host.peekStore()?.getSettings?.())
const clock = (at: number) => new Date(at).toLocaleString()

/** Refuses work an agent would start here while new work is paused. */
export function assertTakesNewWork(runtime: OrcaRuntimeService): void {
  if (pausedAt(runtime) !== null) {
    throw new OrchestrationError('new_work_paused', NEW_WORK_REFUSED, { effectsApplied: false })
  }
}

export async function pauseNewWork(runtime: OrcaRuntimeService): Promise<NewWorkPauseStatus> {
  const before = pausedAt(runtime)
  const at = before ?? Date.now()
  // Saved again when repeated: the pause it sees may not be on disk yet.
  await savePause(runtime, at)
  if (before === null) {
    announceWhenQuiet(runtime, at)
  }
  return readNewWorkPause(runtime)
}

async function savePause(runtime: OrcaRuntimeService, at: number | null): Promise<void> {
  const store = runtime.parts.host.requireStore()
  if (!store.updateSettingsAndFlush) {
    throw new Error('This Orca host cannot save a pause.')
  }
  await store.updateSettingsAndFlush({ newWorkPausedAt: at }, { notifyListeners: true })
}

/** One notice once nothing runs; a host that cannot count all its work never says it is quiet. */
function announceWhenQuiet(runtime: OrcaRuntimeService, at: number, sawWork = true): void {
  const checkLater = () =>
    setTimeout(async () => {
      const status = await readNewWorkPause(runtime).catch(() => null)
      if (pausedAt(runtime) !== at) {
        return
      }
      if (!status || status.running.length || status.unknown.length) {
        sawWork = true
        checkLater()
        return
      }
      if (sawWork) {
        notify(runtime, `host-quiet:${at}`, 'This Orca host is quiet', 'No agent works any more.')
      }
    }, QUIET_CHECK_MS).unref()
  checkLater()
}

/** After each start while paused, so nobody forgets the pause. */
export function announceStillPaused(runtime: OrcaRuntimeService): void {
  const at = pausedAt(runtime)
  if (at !== null) {
    const body = `Paused since ${clock(at)}. Lift it with \`orca host resume\`.`
    notify(runtime, `host-still-paused:${at}`, 'New work is still paused', body)
    announceWhenQuiet(runtime, at, false)
  }
}

function notify(runtime: OrcaRuntimeService, id: string, title: string, body: string): void {
  console.log(`[new-work-pause] ${title}. ${body}`)
  runtime.parts.events.mobileNotifications.dispatchOwnerNotice(
    { id, title, body },
    runtime.parts.host.requireStore().getSettings().notifications
  )
}

export async function readNewWorkPause(runtime: OrcaRuntimeService): Promise<NewWorkPauseStatus> {
  const at = pausedAt(runtime)
  const due =
    at === null ? [] : runtime.parts.commands.automationController.service?.dueAutomations()
  return {
    pausedAt: at,
    ...(await readRunningWork(runtime)),
    heldAutomations: (due ?? []).map((automation) => ({
      name: automation.name,
      dueAt: onceDueAt(automation) ?? automation.nextRunAt
    }))
  }
}

/** What a reboot would cut: the agents `orca agent list` shows, and starts not listed there yet. */
async function readRunningWork(runtime: OrcaRuntimeService) {
  const { agents, overview, commands, queries } = runtime.parts
  const running: string[] = []
  const unknown: string[] = []
  if (hasPendingOrchestrationRequests()) {
    running.push('a worker start or message still being prepared')
  }
  const starting = commands.automationController.service?.startsInProgress ?? 0
  if (starting) {
    running.push(`${starting} automation start or precheck`)
  }
  const host = getStructuredAgentSessionHost()
  const busyChats = new Set(
    (host?.deps.store.listRecords() ?? [])
      .map(({ sessionId }) => sessionId)
      .filter((id) => host?.reads.agentStarting(id) || host?.hasChildWorkOpen(id))
  )
  const listed = new Set<string>()
  try {
    const list = projectAgentConversationList(
      await overview.getWorktreePs(AGENT_LIMIT, true, false, undefined, { agentInventory: true })
    )
    for (const { paneKey, state, title, agent, kind, workspace } of list.agents) {
      listed.add(paneKey)
      const chat = structuredAgentSessionIdFromTabId(paneKey.split(':')[0])
      const inBackground = chat !== null && busyChats.delete(chat)
      if (state !== 'done' || inBackground) {
        const doing = state === 'done' ? 'background work' : state
        running.push(`${title ?? agent ?? kind} in ${workspace} (${doing})`)
      }
    }
    const { terminals } = await queries.listTerminals(undefined, AGENT_LIMIT, { takes: () => true })
    for (const { handle, ptyId, connected, tabId, leafId, recordedPaneKey } of terminals) {
      const agent = connected && ptyId ? agents.getPaneTerminalAgent(ptyId) : null
      if (agent && !listed.has(recordedPaneKey ?? `${tabId}:${leafId}`)) {
        unknown.push(`${agent} in terminal ${handle} (reports no status)`)
      }
    }
    if (list.truncated || terminals.length === AGENT_LIMIT) {
      unknown.push('agents beyond the listing limit')
    }
  } catch (error) {
    unknown.push(`agents (${errorMessage(error)})`)
  }
  running.push(...[...busyChats].map((id) => `chat ${id} (starting or background work)`))
  return { running, unknown }
}

export async function resumeNewWork(runtime: OrcaRuntimeService): Promise<NewWorkResumeResult> {
  const at = pausedAt(runtime)
  if (at === null) {
    return { pausedAt: null, happened: [] }
  }
  await savePause(runtime, null)
  const happened = releaseHeldMail(runtime, at)
  happened.push(...(await runHeldAutomations(runtime, at)))
  const host = getStructuredAgentSessionHost()
  const offers = host
    ? await listRestartOffers(runtime.parts.recovery.terminalWorkerRestartOffers, host, undefined)
    : []
  if (offers.length) {
    happened.push(
      `${offers.length} agent(s) cut by a restart wait for you in Orca's restart offer.`
    )
  }
  return { pausedAt: at, happened }
}

/** Older mail of a chat goes only where a restart would offer it, so a chat a reboot cut stays cut. */
function releaseHeldMail(runtime: OrcaRuntimeService, since: number): string[] {
  const { mail, resume } = runtime.parts
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const lines: string[] = []
  for (const mailbox of db.inbox.getUndeliveredUnreadMailboxHandles()) {
    // SQLite stores whole seconds.
    const held = db.inbox
      .getUndeliveredUnreadMessages(mailbox)
      .filter((row) => Date.parse(exposeUtcTimestamp(row.created_at) ?? '') >= since - 1_000).length
    if (held) {
      lines.push(`${held} held message(s) offered again to ${mailbox}.`)
    }
    if (held || structuredMailboxCustody(mailbox, db) === 'elsewhere') {
      mail.deliverPendingMessagesForHandle(mailbox)
    }
  }
  mail.redriveRestoredStructuredMail()
  resume.retrySleptMailboxWakes()
  const host = getStructuredAgentSessionHost()
  host?.deps.store.listRecords().forEach(({ sessionId }) => host.queued.refresh(sessionId))
  return lines
}

async function runHeldAutomations(runtime: OrcaRuntimeService, since: number): Promise<string[]> {
  const store = runtime.parts.host.requireStore()
  const resumedAt = Date.now()
  await runtime.parts.commands.automationController.service?.evaluateDueRuns()
  const names = new Map(store.listAutomations().map(({ id, name }) => [id, name]))
  // A start stopped after its precheck was created before the pause.
  const heldSince = since - MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS * 1000
  const describe = (run: AutomationRun): string[] => {
    const name = `Automation "${names.get(run.automationId) ?? run.title}"`
    const due = `due ${clock(run.scheduledFor)}`
    if (run.error === NEW_WORK_PAUSED_REASON && run.trigger === 'scheduled') {
      const runs = store.listAutomationRuns(run.automationId)
      const isLatest = runs.find(({ trigger }) => trigger === 'scheduled')?.id === run.id
      // An earlier pause can have held it, and it can have run since.
      return run.createdAt >= heldSince && isLatest && scheduledStartRetryDue(runs, Infinity)
        ? [`${name}: held at its start, ${due}. It is tried again if its Grace allows.`]
        : []
    }
    if (run.error === NEW_WORK_PAUSED_REASON && (run.lastOccurrenceAt ?? run.createdAt) >= since) {
      return [
        `${name}: ${run.occurrenceCount ?? 1} event(s) skipped. Its history can rerun the latest.`
      ]
    }
    if (run.createdAt < resumedAt || run.trigger !== 'scheduled') {
      return []
    }
    const outcome = run.status.startsWith('skipped')
      ? 'missed'
      : run.status === 'dispatch_failed'
        ? 'could not start'
        : 'is starting'
    return [`${name}: ${outcome}, ${due}${run.error ? ` (${run.error})` : ''}.`]
  }
  return store.listAutomationRuns().flatMap(describe)
}
