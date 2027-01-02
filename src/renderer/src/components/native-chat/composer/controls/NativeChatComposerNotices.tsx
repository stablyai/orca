import { useId, useState } from 'react'
import {
  AlertCircle,
  ChevronDown,
  EyeOff,
  MonitorUp,
  Paperclip,
  ServerOff,
  Smartphone,
  Users,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
import { NativeChatActionButton } from './NativeChatActionButton'
import { NativeChatNoticeLine } from './NativeChatNoticeLine'
import { NativeChatSignInRow } from '../../host-access/NativeChatSignInRow'
import { useNativeChatNoticeAuthRecovery } from '../../antigravity-auth/NativeChatAntigravityAuthRecovery'
import type { NativeChatComposerNotice } from './native-chat-composer-notice'

/** Keep the live region mounted so screen readers announce the first notice; show errors first. */
export function NativeChatComposerNotices({
  notices,
  className
}: {
  notices: readonly NativeChatComposerNotice[]
  className?: string
}): React.JSX.Element {
  if (notices.length === 0) {
    return <ul aria-live="polite" />
  }
  const ordered = [...notices].sort(
    (a, b) => Number(b.kind === 'error') - Number(a.kind === 'error')
  )
  return (
    <ul
      aria-live="polite"
      className={cn(
        'divide-y divide-border overflow-hidden rounded-md border border-border bg-card text-xs text-card-foreground',
        ordered[0]?.kind === 'error' && !ordered[0].signIn && 'border-destructive/30',
        className
      )}
    >
      {ordered.map((notice) => (
        <NoticeRow key={notice.key} notice={notice} />
      ))}
    </ul>
  )
}

export function NativeChatPromptSlotNotices({
  notices
}: {
  notices: readonly NativeChatComposerNotice[]
}): React.JSX.Element {
  return (
    <div
      className={cn(
        notices.length > 0 && 'mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4'
      )}
    >
      <NativeChatComposerNotices notices={notices} />
    </div>
  )
}

function NoticeAction({
  status,
  ...action
}: NonNullable<NativeChatComposerNotice['action']>): React.JSX.Element {
  return status ? (
    <span className="flex max-w-full flex-wrap items-center gap-1.5">
      {status}
      <NativeChatActionButton wraps {...action} />
    </span>
  ) : (
    <NativeChatActionButton wraps {...action} />
  )
}

/** Words from outside Orca, apart from the notice and copyable. */
function NoticeReport({ id, text }: { id?: string; text: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div id={id} className="relative mb-2 ml-8 mr-2.5 rounded-md border border-border bg-muted">
      <pre
        data-native-chat-code-content
        className="scrollbar-sleek max-h-28 select-text overflow-auto whitespace-pre-wrap break-words py-1.5 pl-2 pr-8 font-mono text-2xs text-foreground"
      >
        {text}
      </pre>
      <NativeChatCopyButton
        text={text}
        label={t('components.native-chat.notices.copyError', 'Copy error')}
        className="absolute right-0.5 top-0.5"
      />
    </div>
  )
}

function NoticeAuthRecovery({
  failure
}: {
  failure: NonNullable<NativeChatComposerNotice['failure']>
}): React.JSX.Element | null {
  const recovery = useNativeChatNoticeAuthRecovery(failure)
  return recovery ? (
    <div className="flex flex-wrap items-center gap-1.5 pr-2.5 pb-1.5 pl-8 text-muted-foreground">
      {recovery.offer ? <span>{recovery.offer}</span> : null}
      {recovery.actions}
    </div>
  ) : null
}

function NoticeRow({ notice }: { notice: NativeChatComposerNotice }): React.JSX.Element {
  const t = useTranslate()
  const detailsId = useId()
  const [openDetails, setOpenDetails] = useState<string>()
  const open = Boolean(notice.details) && openDetails === notice.details
  const isError = notice.kind === 'error' && !notice.signIn
  const isHostWarning = notice.kind === 'host' && notice.tone === 'warning'
  const Icon =
    notice.kind === 'host'
      ? ServerOff
      : notice.kind === 'device'
        ? Smartphone
        : notice.kind === 'hidden-characters'
          ? EyeOff
          : isError
            ? AlertCircle
            : notice.kind === 'move'
              ? MonitorUp
              : notice.kind === 'chat-share'
                ? Users
                : notice.kind === 'progress'
                  ? LoadingSpinner
                  : Paperclip
  const detailsLabel = t('components.native-chat.notices.details', 'Details')
  const dismissLabel = t('components.native-chat.notices.dismiss', 'Dismiss')
  const controls =
    notice.details || notice.onDismiss ? (
      <>
        {notice.details ? (
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            aria-label={detailsLabel}
            title={detailsLabel}
            onClick={() => setOpenDetails(open ? undefined : notice.details)}
          >
            <ChevronDown className={cn(open && 'rotate-180')} />
          </Button>
        ) : null}
        {notice.onDismiss ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={dismissLabel}
            title={dismissLabel}
            onClick={notice.onDismiss}
          >
            <X />
          </Button>
        ) : null}
      </>
    ) : null
  return (
    <li data-notice-kind={notice.kind} className={cn('flow-root', isError && 'bg-destructive/5')}>
      {notice.signIn ? (
        <NativeChatSignInRow
          view={notice.signIn}
          sentence={notice.text}
          surface="composer"
          controls={controls}
          className="px-2.5 py-1.5"
        />
      ) : (
        <NativeChatNoticeLine
          className="px-2.5 py-1.5"
          icon={
            <Icon
              className={cn(
                'text-muted-foreground',
                (isError || isHostWarning) && 'text-destructive'
              )}
            />
          }
          text={notice.content ?? notice.text}
          textClassName={cn(
            'text-muted-foreground',
            isError && 'text-foreground',
            isHostWarning && 'text-destructive'
          )}
          action={notice.action ? <NoticeAction {...notice.action} /> : null}
          controls={controls}
        />
      )}
      {notice.failure ? <NoticeAuthRecovery failure={notice.failure} /> : null}
      {open && notice.details ? <NoticeReport id={detailsId} text={notice.details} /> : null}
      {notice.errorText ? <NoticeReport text={notice.errorText} /> : null}
    </li>
  )
}
