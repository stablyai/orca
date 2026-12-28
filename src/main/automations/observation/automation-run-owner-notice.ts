import { AUTOMATION_RUN_OWNER_NOTICE_SENDER } from '../../../shared/orchestration/mailbox/background-wake-sender'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isLiveChildWork } from '../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  orchestrationDbClassLoading,
  whenOrchestrationDbClassLoads
} from '../../runtime/orchestration/db/orchestration-db-class'
import {
  replaceWrappedDispatchCapabilities,
  stringifyRedactedPayload
} from '../../runtime/orchestration/terminal-authority/views/worker-terminal-redaction'
import { WORKER_MODEL_WAIT_MS } from '../../runtime/orchestration/workers/turn-stops/worker-model-wait-report'

export { AUTOMATION_RUN_OWNER_NOTICE_SENDER }
export const AUTOMATION_RUN_QUIET_MS = WORKER_MODEL_WAIT_MS

const NOTICE_WHAT_MAX_CHARS = 160

export type AutomationRunOwnerNoticeDeps = {
  getDb: () => OrchestrationDb | null
  notify: (handle: string, messageType: string) => void
}

export type AutomationRunPromptSummary = {
  kind: 'permission' | 'question'
  promptId: string
  what?: string
}

export function automationRunPromptNoticeId(runId: string, promptId: string): string {
  return `automation-run:${runId}:prompt:${promptId}`
}

export function automationRunQuietNoticeId(runId: string, turnItemId: string): string {
  return `automation-run:${runId}:quiet:${turnItemId}`
}

export function automationRunBlockedNoticeId(runId: string, blockedReason: string): string {
  return `automation-run:${runId}:blocked:${blockedReason}`
}

type NoticeRecipientBot = Pick<Bot, 'id' | 'chatSessionId'> &
  Partial<Pick<Bot, 'shares' | 'shareViewer'>>

/** Derived recipient: the chat that manually started the run; else a bot automation's Home Chat
 *  when the run is in a different conversation; else nobody. Never mails the run's own chat. */
export function resolveAutomationRunNoticeRecipient(
  run: Pick<AutomationRun, 'startedBy' | 'chatSessionId'>,
  automation: Pick<Automation, 'bot'> | undefined,
  bots: readonly NoticeRecipientBot[]
): OrcaSessionId | null {
  const starterId = run.startedBy?.sessionId
  if (starterId && starterId !== run.chatSessionId && isOrcaSessionId(starterId)) {
    return starterId
  }
  const botId = automation?.bot?.botId
  const bot = botId ? bots.find((entry) => entry.id === botId) : undefined
  if (!bot) {
    return null
  }
  const home = automation?.bot?.home
  // A teammate's automation mails that teammate's Home, falling back to the owner's when unopened or gone.
  const homeChatId = (home ? botHome(bot, { accountId: home }) : null) ?? bot.chatSessionId
  if (homeChatId && homeChatId !== run.chatSessionId && isOrcaSessionId(homeChatId)) {
    return homeChatId
  }
  return null
}

/** Notices write the owner's mail synchronously; on a profile that never loaded the database code,
 *  the first one would fail and wait for the next status change. */
export function ownerNoticeDatabaseLoading(
  ...args: Parameters<typeof resolveAutomationRunNoticeRecipient>
): Promise<unknown> | null {
  return resolveAutomationRunNoticeRecipient(...args) ? orchestrationDbClassLoading() : null
}

function cleanNoticeText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  const normalized = replaceWrappedDispatchCapabilities(value).value.replaceAll(/\s+/g, ' ').trim()
  return normalized ? ellipsizeCodeUnits(normalized, NOTICE_WHAT_MAX_CHARS) : undefined
}

export function describeAutomationPrompt(
  prompt: AgentJournalRenderItem
): AutomationRunPromptSummary | null {
  const { body } = prompt
  if (body.kind === 'approval') {
    const what = cleanNoticeText(body.title || body.displayName || body.toolName)
    return { kind: 'permission', promptId: prompt.itemId, ...(what ? { what } : {}) }
  }
  if (body.kind === 'question') {
    const what = cleanNoticeText(body.question || body.questions?.[0]?.question)
    return { kind: 'question', promptId: prompt.itemId, ...(what ? { what } : {}) }
  }
  return null
}

export function hasAutomationRunBackgroundWork(
  summary: Pick<AgentSessionStatusSummary, 'backgroundTasks' | 'children'> | undefined
): boolean {
  return Boolean(
    summary?.backgroundTasks?.some(isLiveChildWork) || summary?.children?.some(isLiveChildWork)
  )
}

function automationCommands(automationId: string, runId: string): string {
  return [
    `Check status: orca automations runs --id ${automationId}`,
    `Cancel run: orca automations cancel-run --id ${automationId} --run ${runId}`
  ].join('\n')
}

export type AutomationRunNoticeSendResult = 'sent' | 'duplicate' | 'failed'

function sendNotice(
  deps: AutomationRunOwnerNoticeDeps,
  recipientSessionId: OrcaSessionId,
  notice: {
    id: string
    subject: string
    body: string
    payload: Record<string, unknown>
  }
): AutomationRunNoticeSendResult {
  try {
    const db = deps.getDb()
    if (!db) {
      return 'failed'
    }
    if (db.inbox.getMessageById(notice.id)) {
      return 'duplicate'
    }
    const message = db.messages.insertMessage({
      id: notice.id,
      from: AUTOMATION_RUN_OWNER_NOTICE_SENDER,
      to: formatOrcaSessionAddress(recipientSessionId),
      subject: replaceWrappedDispatchCapabilities(notice.subject).value,
      body: replaceWrappedDispatchCapabilities(notice.body).value,
      type: 'escalation',
      priority: 'high',
      payload: stringifyRedactedPayload(notice.payload)
    })
    deps.notify(message.to_handle, message.type)
    return 'sent'
  } catch (error) {
    console.warn('[automations] failed to send run owner notice', notice.id, error)
    return 'failed'
  }
}

export function notifyAutomationRunPrompt(
  deps: AutomationRunOwnerNoticeDeps,
  recipientSessionId: OrcaSessionId,
  run: Pick<AutomationRun, 'id' | 'automationId' | 'title' | 'chatSessionId'>,
  automationName: string,
  prompt: AutomationRunPromptSummary
): AutomationRunNoticeSendResult {
  const label = prompt.kind === 'question' ? 'question' : 'permission prompt'
  const where = run.chatSessionId ? ` in chat ${run.chatSessionId}` : ''
  const detail = prompt.what ? `\n\nPrompt: ${prompt.what}` : ''
  return sendNotice(deps, recipientSessionId, {
    id: automationRunPromptNoticeId(run.id, prompt.promptId),
    subject: `Automation "${automationName}" is waiting on a ${label}`,
    body: `Automation "${automationName}" (run ${run.id}) is waiting on a ${label}${where}.${detail}\n\n${automationCommands(run.automationId, run.id)}`,
    payload: {
      automationId: run.automationId,
      runId: run.id,
      ...(run.chatSessionId ? { chatSessionId: run.chatSessionId } : {}),
      notice: prompt.kind,
      promptId: prompt.promptId,
      ...(prompt.what ? { what: prompt.what } : {})
    }
  })
}

export function notifyAutomationRunQuiet(
  deps: AutomationRunOwnerNoticeDeps,
  recipientSessionId: OrcaSessionId,
  run: Pick<AutomationRun, 'id' | 'automationId' | 'title' | 'chatSessionId'>,
  automationName: string,
  turnItemId: string,
  waitedMs: number
): AutomationRunNoticeSendResult {
  const minutes = Math.max(1, Math.round(waitedMs / 60_000))
  const where = run.chatSessionId ? ` in chat ${run.chatSessionId}` : ''
  return sendNotice(deps, recipientSessionId, {
    id: automationRunQuietNoticeId(run.id, turnItemId),
    subject: `Automation "${automationName}" has had no output for ${minutes} min`,
    body: `Automation "${automationName}" (run ${run.id}) has had no output${where} for ${minutes} min. It is still running; nothing was stopped.\n\n${automationCommands(run.automationId, run.id)}`,
    payload: {
      automationId: run.automationId,
      runId: run.id,
      ...(run.chatSessionId ? { chatSessionId: run.chatSessionId } : {}),
      notice: 'quiet',
      turnItemId,
      waitedMs
    }
  })
}

export function notifyAutomationRunTerminalBlocked(
  deps: AutomationRunOwnerNoticeDeps,
  recipientSessionId: OrcaSessionId,
  run: Pick<AutomationRun, 'id' | 'automationId' | 'title' | 'terminalPaneKey'>,
  automationName: string,
  blockedReason: string,
  error: string
): boolean {
  const detail = cleanNoticeText(error)
  return (
    sendNotice(deps, recipientSessionId, {
      id: automationRunBlockedNoticeId(run.id, blockedReason),
      subject: `Automation "${automationName}" is blocked`,
      body: `Automation "${automationName}" (run ${run.id}) stopped because its terminal agent is blocked (${blockedReason})${detail ? `: ${detail}` : '.'}\n\n${automationCommands(run.automationId, run.id)}`,
      payload: {
        automationId: run.automationId,
        runId: run.id,
        ...(run.terminalPaneKey ? { terminalPaneKey: run.terminalPaneKey } : {}),
        notice: 'blocked',
        blockedReason,
        ...(detail ? { what: detail } : {})
      }
    }) === 'sent'
  )
}

export function runtimeNoticeDeps(runtime: {
  getOrchestrationDb?: () => OrchestrationDb
  notifyMessageArrived?: (handle: string, type: string) => void
}): AutomationRunOwnerNoticeDeps {
  return {
    getDb: () => {
      try {
        return runtime.getOrchestrationDb?.() ?? null
      } catch {
        return null
      }
    },
    notify: (handle, type) => runtime.notifyMessageArrived?.(handle, type)
  }
}

export function createRuntimeTerminalBlockedNotifier(
  runtime: {
    getOrchestrationDb?: () => OrchestrationDb
    notifyMessageArrived?: (handle: string, type: string) => void
    bots?: { list: () => readonly Pick<Bot, 'id' | 'chatSessionId'>[] }
  },
  listAutomations: () => readonly Pick<Automation, 'id' | 'name' | 'bot'>[]
) {
  return (run: AutomationRun, blockedReason: string, error: string): void =>
    // A profile's first notice can come before the database code loads; nothing retries this one.
    whenOrchestrationDbClassLoads(() => {
      try {
        const automation = listAutomations().find((entry) => entry.id === run.automationId)
        const recipient = resolveAutomationRunNoticeRecipient(
          run,
          automation,
          runtime.bots?.list() ?? []
        )
        if (!recipient) {
          return
        }
        notifyAutomationRunTerminalBlocked(
          runtimeNoticeDeps(runtime),
          recipient,
          run,
          automation?.name ?? run.title,
          blockedReason,
          error
        )
      } catch (notifyError) {
        console.warn('[automations] failed to notify terminal blocked run', run.id, notifyError)
      }
    })
}
