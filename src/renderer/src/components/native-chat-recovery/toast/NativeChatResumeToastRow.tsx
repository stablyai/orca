import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  resumeFailureGuidance,
  type ResumeFailureAction
} from '../failures/native-chat-resume-failure-guidance'
import { resumeActivityLabel } from '../tree/native-chat-resume-activity-label'
import type { ResumeToastRow } from './native-chat-resume-toast-view'

// Quietest first so Open (or the final continue action) ends flush with the timestamp edge.
const ACTION_ORDER: Record<ResumeFailureAction, number> = { dismiss: 0, retry: 1, open: 2 }

function rowActions(row: ResumeToastRow, remote: boolean, t: Translate): ResumeFailureAction[] {
  if (row.state !== 'needs-you') {
    return []
  }
  if (row.openOnly) {
    // A terminal worker whose resume was refused is settled already: its coordinator heard it was lost.
    return row.candidate.surface === 'terminal' ? [] : ['open']
  }
  const guided: ResumeFailureAction[] = row.failure
    ? (() => {
        const guidance = resumeFailureGuidance(row.failure, t)
        return [guidance.primary, guidance.secondary].filter(
          (action): action is ResumeFailureAction => action !== null
        )
      })()
    : ['retry', 'open']
  const shown =
    row.candidate.surface === 'terminal' ? guided.filter((action) => action !== 'open') : guided
  // A server's chats can only be hidden by closing; this machine's can always be dismissed.
  const actions = remote
    ? shown.filter((action) => action !== 'dismiss')
    : [...shown.filter((action) => action !== 'dismiss'), 'dismiss' as const]
  return actions.sort((a, b) => ACTION_ORDER[a] - ACTION_ORDER[b])
}

function actionLabel(action: ResumeFailureAction, row: ResumeToastRow, t: Translate): string {
  if (action === 'open') {
    return t('auto.components.NativeChatResumeToast.open', 'Open')
  }
  if (action === 'dismiss') {
    return t('auto.components.NativeChatResumeToast.dismiss', 'Dismiss')
  }
  return row.failure
    ? t('auto.components.NativeChatResumeToast.retry', 'Retry')
    : t('auto.components.NativeChatResumeToast.resume', 'Resume')
}

function StateMark({ row }: { row: ResumeToastRow }): React.JSX.Element {
  const t = useTranslate()
  if (row.state === 'stopped') {
    // A plain dot: an empty circle would read as a checkbox, and nothing here is selectable.
    return (
      <span
        role="img"
        aria-label={t('auto.components.NativeChatResumeToast.stateStopped', 'Stopped')}
        className="inline-flex size-4 shrink-0 items-center justify-center"
      >
        <span className="size-1.5 rounded-full bg-muted-foreground/60" />
      </span>
    )
  }
  const [Icon, className, label] =
    row.state === 'resumed'
      ? [
          CheckCircle2,
          'text-status-success',
          t('auto.components.NativeChatResumeToast.stateResumed', 'Resumed')
        ]
      : row.state === 'needs-you'
        ? [
            AlertCircle,
            'text-status-warning',
            t('auto.components.NativeChatResumeToast.stateNeedsYou', 'Needs you')
          ]
        : [
            Loader2,
            'animate-spin text-muted-foreground motion-reduce:animate-none',
            t('auto.components.NativeChatResumeToast.stateResuming', 'Resuming')
          ]
  return (
    // As wide as the header's icon, so the two columns line up.
    <span
      role="img"
      aria-label={label}
      className="inline-flex size-4 shrink-0 items-center justify-center"
    >
      <Icon className={`size-3.5 ${className}`} />
    </span>
  )
}

export function NativeChatResumeToastRow({
  row,
  name,
  bot,
  age,
  busy,
  remote,
  onAction
}: {
  row: ResumeToastRow
  name: string
  bot?: Bot | null
  age: string
  busy: boolean
  remote: boolean
  onAction: (action: ResumeFailureAction, sessionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const actions = rowActions(row, remote, t)
  const reason = row.openOnly
    ? t('auto.components.NativeChatResumeFailureGuidance.fallbackShort', 'Couldn’t resume.')
    : row.failure
      ? resumeFailureGuidance(row.failure, t).text
      : row.state === 'needs-you' || row.state === 'stopped'
        ? resumeActivityLabel(row.candidate.activity, t)?.summary
        : undefined
  const fullName = bot ? `${name} · ${bot.name}` : name
  const multiAction = actions.length > 1
  return (
    <li className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40">
      <StateMark row={row} />
      <div className="min-w-0 flex-1">
        <div className="@container flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-xs text-foreground/90" title={name}>
            {name}
          </span>
          {bot && (
            <span
              className="flex max-w-[clamp(6rem,42cqi,12rem)] shrink-0 items-center gap-1 text-2xs text-muted-foreground"
              title={bot.name}
            >
              <BotAvatar bot={bot} className="size-3 rounded-sm border-0 text-[8px]" />
              <span className="min-w-0 truncate">{bot.name}</span>
            </span>
          )}
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{age}</span>
        </div>
        {(reason || actions.length > 0) && (
          <div
            className={`mt-0.5 flex min-w-0 items-center gap-y-0.5 ${multiAction ? 'flex-wrap gap-x-3' : 'gap-x-1'}`}
          >
            {reason && (
              <p
                className={`${multiAction ? 'max-w-full min-w-0 shrink-0 grow-[9999] basis-auto' : 'min-w-0 flex-1'} truncate text-[11px] leading-snug text-muted-foreground`}
                title={reason}
              >
                {reason}
              </p>
            )}
            {actions.length > 0 && (
              <div
                className={
                  multiAction
                    ? 'flex max-w-full min-w-0 grow flex-wrap items-center gap-1'
                    : 'ml-auto flex shrink-0 items-center gap-1'
                }
              >
                {actions.map((action, index) => (
                  <Button
                    key={action}
                    variant={
                      action === 'dismiss'
                        ? 'muted-field-icon'
                        : index === actions.length - 1
                          ? 'outline'
                          : 'ghost'
                    }
                    size="xs"
                    className={
                      multiAction
                        ? index === actions.length - 1
                          ? 'ml-auto'
                          : index === 0
                            ? '-ml-2'
                            : undefined
                        : undefined
                    }
                    // Open is read-only, so it stays available. Another chat's Resume runs beside
                    // a resume in flight; a dismissal waits for it, and a chat in it waits for its
                    // reply.
                    disabled={
                      action === 'open' ? false : action === 'dismiss' ? busy : row.held === true
                    }
                    aria-label={`${actionLabel(action, row, t)}: ${fullName}`}
                    onClick={() => onAction(action, row.candidate.sessionId)}
                  >
                    {actionLabel(action, row, t)}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </li>
  )
}
