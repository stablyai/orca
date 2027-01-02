import { ArrowUpRight, X } from 'lucide-react'
import { showToastCard } from '@/lib/notifications/toast-history'
import { translate } from '@/i18n/i18n'
import { toastDurationMs } from '@/lib/notifications/toast-duration'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const CONTINUATION_TOAST_DURATION_MS = 8_000

type AgentSessionContinuationToastProps = {
  agent: string
  agentLabel: string
  workspaceName: string
  executionHostId?: ExecutionHostId
  onOpen: () => void
  onDismiss: () => void
}

/** Calm, compact confirmation that session context was handed off to another agent. */
export function AgentSessionContinuationToast({
  agent,
  agentLabel,
  workspaceName,
  executionHostId,
  onOpen,
  onDismiss
}: AgentSessionContinuationToastProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <div
      data-toast-card
      role="status"
      aria-live="polite"
      className="ml-auto flex w-[min(26rem,var(--width,calc(100vw-2rem)))] max-w-full items-center gap-2.5 rounded-xl border border-(--notice-border) bg-(--notice-surface) py-2.5 pr-2 pl-3 text-popover-foreground shadow-notice"
    >
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-(--notice-secondary-edge) bg-(--notice-secondary)"
      >
        <AgentIcon agent={agent} label={agentLabel} executionHostId={executionHostId} size={16} />
      </span>

      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] leading-4.5 font-medium text-popover-foreground">
          {t('components.agentSessionContinuation.sentShort', 'Context sent to {{agent}}', {
            agent: agentLabel
          })}
        </p>
        {workspaceName ? (
          <p
            className="mt-0.5 truncate text-xs leading-4 text-muted-foreground"
            title={workspaceName}
          >
            {workspaceName}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="secondary"
          size="toolbar"
          aria-label={
            workspaceName
              ? t('components.agentSessionContinuation.openWorkspaceNamed', 'Open {{workspace}}', {
                  workspace: workspaceName
                })
              : t('components.workspace.creation.goToWorkspace', 'Go to workspace')
          }
          onClick={onOpen}
        >
          {t('components.agentSessionContinuation.openWorkspace', 'Open')}
          <ArrowUpRight className="size-3 text-muted-foreground" aria-hidden="true" />
        </Button>

        <button
          type="button"
          data-close-button
          aria-label={t('common.close', 'Close')}
          {...keepPaneFocusPressProps}
          onClick={onDismiss}
          className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

export function showAgentSessionContinuationToast({
  agent,
  agentLabel,
  workspaceId,
  workspaceName,
  executionHostId
}: {
  agent: string
  agentLabel: string
  workspaceId: string
  workspaceName: string
  executionHostId?: ExecutionHostId
}): string | number {
  return showToastCard(
    {
      title: translate(
        'components.agentSessionContinuation.sentShort',
        'Context sent to {{agent}}',
        { agent: agentLabel }
      ),
      description: workspaceName
    },
    (id) => (
      <AgentSessionContinuationToast
        agent={agent}
        agentLabel={agentLabel}
        workspaceName={workspaceName}
        executionHostId={executionHostId}
        onOpen={() => {
          toast.dismiss(id)
          activateAndRevealWorkspace(workspaceId, {
            sidebarRevealBehavior: 'auto',
            navigationIntent: 'user-open',
            ...(executionHostId ? { executionHostId } : {})
          })
        }}
        onDismiss={() => toast.dismiss(id)}
      />
    ),
    {
      duration:
        toastDurationMs(useAppStore.getState().settings?.notifications?.toastDuration) ??
        CONTINUATION_TOAST_DURATION_MS,
      dismissible: true,
      closeButton: false,
      unstyled: true
    }
  )
}
