// Needs-you as C1 calls: answers, approvals (through the bound approval dialog) and the server's
// fix actions. Shared by the Needs you tab and a run's own items.
import React, { useRef, useState } from 'react'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { CloudBotApprovalDialog } from './CloudBotApprovalDialog'
import { useCloudBotActionRunner } from './use-cloud-bot-run-actions'
import { useCloudBotsQuery } from './use-cloud-bots-query'
import { openCloudBotPage } from './cloud-bot-page-open'
import { needsYouItemKey, type CloudBotNeedsYouHandlers } from './CloudBotNeedsYouList'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { cloudBotPolicyLoginAgent } from './cloud-bot-login-provider'
import { openCloudBotSavedWork } from './cloud-bot-workspace-open'

export function useCloudBotNeedsYou(reload: () => void): {
  handlers: CloudBotNeedsYouHandlers
  dialog: React.ReactNode
} {
  const runner = useCloudBotActionRunner(reload)
  const [reviewing, setReviewing] = useState<NeedsYouItem | null>(null)
  // Opening a kept old workspace pairs it in main; its key stays busy until that settles. The ref
  // is the guard (a same-frame second click sees it); the state only disables the button.
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set())
  const openingNow = useRef(new Set<string>())
  const approval = reviewing?.approval ?? null
  const taskKey = approval?.taskKey ?? null
  const diff = useCloudBotsQuery(
    'reviewDiff',
    reviewing?.runId && taskKey ? { runId: reviewing.runId, taskKey } : null
  )
  const v = 1 as const
  const handlers: CloudBotNeedsYouHandlers = {
    pending: opening.size ? new Set([...runner.pending, ...opening]) : runner.pending,
    answer: async (item, text) => {
      const approvalId = item.approval?.approvalId
      if (!approvalId) {
        return false
      }
      const result = await runner.run(`answer:${approvalId}`, 'answerQuestion', (requestId) => ({
        approvalId,
        body: { v, requestId, answer: text }
      }))
      return result.ok
    },
    review: (item) => setReviewing(item),
    openRun: (item) =>
      item.runId
        ? openCloudBotPage({ botId: item.botId, view: 'runs', runId: item.runId })
        : undefined,
    act: (item, action) => {
      const key = `${needsYouItemKey(item)}:${action}`
      const task = item.taskKey ?? item.publication?.taskKey ?? item.approval?.taskKey
      const { runId } = item
      switch (action) {
        case 'check_again':
        case 'publish':
          if (runId && task) {
            void runner.run(key, 'publishTask', (requestId) => ({
              runId,
              taskKey: task,
              body: { v, requestId }
            }))
          }
          return
        case 'reverify':
          if (runId && task) {
            void runner.run(key, 'reverifyMerge', (requestId) => ({
              runId,
              taskKey: task,
              body: { v, requestId }
            }))
          }
          return
        case 'use_my_login':
        case 'accept':
          // The caller opts in themself: an invitation is accepted the same way (DESIGN 6.5.1).
          // The item doesn't say which login; the bot does, and the server checks it. The read
          // runs under the action's key, so the button stays busy from the first click on.
          void runner
            .run(key, 'getBot', () => ({ botId: item.botId }), { quiet: true })
            .then((bot) => {
              if (!bot.ok) {
                toast.error(cloudBotsFailureCopy(bot.error, translate))
                return
              }
              const agent = cloudBotPolicyLoginAgent(bot.value.policy)
              void runner.run(key, 'putAgentLogin', (requestId) => ({
                botId: item.botId,
                body: { v, requestId, agent }
              }))
            })
          return
        case 'dismiss':
          if (item.kind === 'handback_saved' && item.workspaceId) {
            const workspaceId = item.workspaceId
            const sandboxId = item.saved?.sandboxId ?? undefined
            void runner.run(key, 'dismissHandbackSaved', (requestId) => ({
              workspaceId,
              body: { v, requestId, ...(sandboxId ? { sandboxId } : {}) }
            }))
          }
          return
        case 'open_saved_work': {
          const sandboxId = item.saved?.sandboxId
          if (!runId || !item.workspaceId || !sandboxId || openingNow.current.has(key)) {
            return
          }
          openingNow.current.add(key)
          setOpening((previous) => new Set(previous).add(key))
          void openCloudBotSavedWork(
            { runId, workspaceId: item.workspaceId, sandboxId },
            translate('cloudBots.saved.name', 'Old workspace: {{task}}', {
              task: item.taskKey ?? item.title
            })
          ).finally(() => {
            openingNow.current.delete(key)
            setOpening((previous) => {
              const next = new Set(previous)
              next.delete(key)
              return next
            })
          })
          return
        }
        case 'continue_in_own_workspace':
          openCloudBotPage({ botId: item.botId, view: 'runs', ...(runId ? { runId } : {}) })
          return
        case 'open_settings':
          openCloudBotPage({
            botId: item.botId,
            view: 'settings',
            ...(item.kind === 'slack_grant_needed' ? { section: 'slack' as const } : {})
          })
          return
        case 'ask_member':
          openCloudBotPage({ botId: item.botId, view: 'settings' })
      }
    }
  }
  const dialog = approval ? (
    <CloudBotApprovalDialog
      open
      onOpenChange={(open) => (open ? undefined : setReviewing(null))}
      approval={approval}
      diff={diff}
      onDecide={async (decision, shown, note) => {
        const result = await runner.run(
          `decide:${approval.approvalId}`,
          'decideApproval',
          (requestId) => ({
            approvalId: approval.approvalId,
            body: {
              v,
              requestId,
              decision,
              // What the approver saw, never what the approval said: a moved head is refused as stale.
              expectedHeadSha: shown.headSha,
              expectedDiffSha256: shown.diffSha256,
              ...(note ? { note } : {})
            }
          }),
          { quiet: true }
        )
        return result.ok ? null : result.error
      }}
    />
  ) : null
  return { handlers, dialog }
}
