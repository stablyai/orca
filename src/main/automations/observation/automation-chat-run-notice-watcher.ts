import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { pendingStructuredAgentSessionPrompt } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import {
  AUTOMATION_RUN_QUIET_MS,
  describeAutomationPrompt,
  hasAutomationRunBackgroundWork,
  notifyAutomationRunPrompt,
  notifyAutomationRunQuiet,
  resolveAutomationRunNoticeRecipient,
  type AutomationRunOwnerNoticeDeps
} from './automation-run-owner-notice'
import type { ChatApprovalHost } from '../../runtime/orchestration/workers/approvals/chat-worker-approval-prompt'
import {
  settleUnattendedRunPrompts,
  type UnattendedBlockedPrompt
} from './automation-run-unattended-prompts'

export type ChatRunNoticeHost = Partial<ChatApprovalHost> & {
  currentWork(sessionId: string): Promise<{
    working(): boolean
    actionablePrompts?(): readonly AgentJournalRenderItem[]
    turnScope?(): { kind: 'turn'; turnItemId: string } | { kind: 'thread' }
    scope?: Parameters<typeof pendingStructuredAgentSessionPrompt>[0]
  } | null>
  readStatusSummary?(
    sessionId: string
  ): Pick<AgentSessionStatusSummary, 'backgroundTasks' | 'children'> | undefined
}

const QUIET_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const

export type ChatRunNoticeWatcher = {
  onPublication: (
    kind: string,
    publication:
      | {
          items: readonly Pick<AgentJournalRenderItem, 'body' | 'turnScope'>[]
          removedItemIds?: readonly string[]
        }
      | undefined
  ) => void
  onTurnChanged: () => void
  dispose: () => void
}

/** Watches one chat automation run for pending prompts and 10-minute quiet stretches. */
export function createAutomationChatRunNoticeWatcher(input: {
  run: Pick<AutomationRun, 'id' | 'automationId' | 'title' | 'chatSessionId' | 'startedBy'>
  sessionId: string
  automation: Pick<Automation, 'name' | 'bot'> | undefined
  bots: readonly Pick<Bot, 'id' | 'chatSessionId'>[]
  host: ChatRunNoticeHost
  deps: AutomationRunOwnerNoticeDeps
  getTurnItemId: () => string | null
  quietMs?: number
  unattended?: boolean
  onBlocked?: (blocked: UnattendedBlockedPrompt) => void
}): ChatRunNoticeWatcher | null {
  const recipient = resolveAutomationRunNoticeRecipient(input.run, input.automation, input.bots)
  if (!recipient && !input.unattended) {
    return null
  }
  const automationName = input.automation?.name ?? input.run.title
  const quietMs = input.quietMs ?? AUTOMATION_RUN_QUIET_MS
  let disposed = false
  let quietTimer: ReturnType<typeof setTimeout> | undefined
  let quietArmedAt = 0
  let quietGeneration = 0
  let quietRetries = 0
  let hasPendingPrompt = false
  const sentPromptIds = new Set<string>()
  let checking = false
  let dirty = false
  let quietPending = false

  const sendPromptNotice = (prompt: AgentJournalRenderItem): void => {
    if (!recipient || sentPromptIds.has(prompt.itemId)) {
      return
    }
    const described = describeAutomationPrompt(prompt)
    if (
      described &&
      notifyAutomationRunPrompt(input.deps, recipient, input.run, automationName, described) !==
        'failed'
    ) {
      sentPromptIds.add(prompt.itemId)
    }
  }

  const clearQuiet = (resetRetries = true): void => {
    quietGeneration++
    quietPending = false
    if (resetRetries) {
      quietRetries = 0
    }
    if (quietTimer !== undefined) {
      clearTimeout(quietTimer)
      quietTimer = undefined
    }
  }
  const armQuiet = (delayMs: number, resetArmedAt: boolean): void => {
    clearQuiet(resetArmedAt)
    if (disposed || hasPendingPrompt || !recipient) {
      return
    }
    if (resetArmedAt) {
      quietArmedAt = Date.now()
    }
    const armedGeneration = quietGeneration
    quietTimer = setTimeout(() => {
      quietTimer = undefined
      if (armedGeneration === quietGeneration) {
        schedule(true)
      }
    }, delayMs)
    quietTimer.unref?.()
  }
  const rearmQuiet = (): void => armQuiet(quietMs, true)
  const check = async (): Promise<void> => {
    if (disposed || checking) {
      return
    }
    checking = true
    try {
      do {
        dirty = false
        const quietElapsed = quietPending
        const checkQuietGeneration = quietGeneration
        quietPending = false
        const runTurnId = input.getTurnItemId()
        if (!runTurnId) {
          hasPendingPrompt = false
          clearQuiet()
          continue
        }
        const work = await input.host.currentWork(input.sessionId)
        if (disposed || !work) {
          return
        }
        const isPendingInRunTurn = pendingStructuredAgentSessionPrompt(work.scope)
        const prompts = (work.actionablePrompts?.() ?? []).filter(
          (item) =>
            item.turnScope?.kind === 'turn' &&
            item.turnScope.turnItemId === runTurnId &&
            isPendingInRunTurn(item)
        )
        if (prompts.length > 0) {
          if (input.unattended) {
            const { blocked } = await settleUnattendedRunPrompts(
              input.host,
              input.sessionId,
              input.run.id,
              runTurnId,
              prompts
            )
            if (disposed) {
              return
            }
            if (blocked) {
              hasPendingPrompt = true
              clearQuiet()
              sendPromptNotice(blocked.prompt)
              if (input.onBlocked) {
                input.onBlocked(blocked)
                return
              }
              continue
            }
            // Refused prompts are not a wait; fall through to quiet tracking when a recipient exists.
          } else {
            hasPendingPrompt = true
            clearQuiet()
            for (const prompt of prompts) {
              sendPromptNotice(prompt)
            }
            continue
          }
        }
        hasPendingPrompt = false
        if (!recipient) {
          continue
        }
        const summary = input.host.readStatusSummary?.(input.sessionId)
        const currentScope = work.turnScope?.()
        const activeTurnItemId = currentScope?.kind === 'turn' ? currentScope.turnItemId : null
        if (
          !work.working() ||
          (activeTurnItemId !== null && activeTurnItemId !== runTurnId) ||
          hasAutomationRunBackgroundWork(summary)
        ) {
          clearQuiet()
          continue
        }
        if (quietElapsed && checkQuietGeneration === quietGeneration) {
          const result = notifyAutomationRunQuiet(
            input.deps,
            recipient,
            input.run,
            automationName,
            runTurnId,
            Math.max(quietMs, Date.now() - quietArmedAt)
          )
          if (result === 'failed' && quietRetries < QUIET_RETRY_DELAYS_MS.length) {
            const delayMs = QUIET_RETRY_DELAYS_MS[quietRetries]
            quietRetries += 1
            armQuiet(delayMs, false)
          }
        } else if (!quietElapsed) {
          rearmQuiet()
        }
      } while ((dirty || quietPending) && !disposed)
    } catch {
      // Notice checks are best-effort and must never fail run observation.
    } finally {
      checking = false
      if ((dirty || quietPending) && !disposed) {
        queueMicrotask(() => void check())
      }
    }
  }
  const schedule = (quietElapsed = false): void => {
    if (disposed) {
      return
    }
    dirty = true
    if (quietElapsed) {
      quietPending = true
    }
    queueMicrotask(() => void check())
  }
  return {
    onPublication: (kind, publication) => {
      const touchesPrompt =
        kind !== 'commit' ||
        Boolean(
          publication?.items.some(
            (item) =>
              item.body.kind === 'approval' ||
              item.body.kind === 'question' ||
              item.body.kind === 'turn'
          ) || publication?.removedItemIds?.length
        )
      if (touchesPrompt) {
        schedule()
      } else if (!hasPendingPrompt) {
        const runTurnId = input.getTurnItemId()
        const hasRunOutput = Boolean(
          runTurnId &&
          publication?.items.some(
            (item) => item.turnScope?.kind !== 'turn' || item.turnScope.turnItemId === runTurnId
          )
        )
        if (hasRunOutput) {
          rearmQuiet()
        }
      }
    },
    onTurnChanged: () => {
      schedule()
    },
    dispose: () => {
      disposed = true
      clearQuiet()
    }
  }
}
