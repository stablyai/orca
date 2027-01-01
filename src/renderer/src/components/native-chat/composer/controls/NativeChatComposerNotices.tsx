import {
  AlertCircle,
  EyeOff,
  MonitorUp,
  Paperclip,
  ServerOff,
  Smartphone,
  Users,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
import { NativeChatActionButton } from './NativeChatActionButton'
import { NativeChatSignInRow } from '../../host-access/NativeChatSignInRow'
import { NativeChatDetailsDisclosure } from '../../messages/diagnostics/NativeChatProviderDetails'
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
      <NativeChatActionButton {...action} />
    </span>
  ) : (
    <NativeChatActionButton {...action} />
  )
}

function NoticeDetails({
  text,
  className
}: {
  text: string | undefined
  className: string
}): React.JSX.Element | null {
  const t = useTranslate()
  return text ? (
    <div className={className}>
      <NativeChatDetailsDisclosure summary={t('components.native-chat.notices.details', 'Details')}>
        {text}
      </NativeChatDetailsDisclosure>
    </div>
  ) : null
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
  if (notice.signIn) {
    return (
      <li data-notice-kind={notice.kind}>
        <NativeChatSignInRow
          view={notice.signIn}
          sentence={notice.text}
          surface="composer"
          className="px-2.5 py-1.5"
        />
        <NoticeDetails text={notice.details} className="px-2.5 pb-1.5" />
      </li>
    )
  }
  const isError = notice.kind === 'error'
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
                : Paperclip
  const dismissLabel = t('components.native-chat.notices.dismiss', 'Dismiss')
  return (
    <li data-notice-kind={notice.kind} className={cn(isError && 'bg-destructive/5')}>
      <div className="flex items-start gap-2 px-2.5 py-1.5">
        <Icon
          aria-hidden
          className={cn(
            'mt-0.5 size-3.5 shrink-0',
            'text-muted-foreground',
            isError && 'text-destructive',
            isHostWarning && 'text-destructive'
          )}
        />
        <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
          <p
            className={cn(
              'min-w-0 flex-1 basis-56 select-text py-px leading-5 [overflow-wrap:anywhere]',
              'text-muted-foreground',
              isError && 'text-foreground',
              isHostWarning && 'text-destructive'
            )}
          >
            {notice.content ?? notice.text}
          </p>
          {notice.action ? <NoticeAction {...notice.action} /> : null}
        </div>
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
      </div>
      {notice.failure ? <NoticeAuthRecovery failure={notice.failure} /> : null}
      <NoticeDetails text={notice.details} className="pr-2.5 pb-1.5 pl-6" />
      {notice.errorText ? (
        <div className="relative mb-2 ml-8 mr-2.5 rounded-md border border-border bg-muted">
          <pre className="scrollbar-sleek max-h-28 select-text overflow-auto whitespace-pre-wrap break-words py-1.5 pl-2 pr-8 font-mono text-2xs text-foreground">
            {notice.errorText}
          </pre>
          <NativeChatCopyButton
            text={notice.errorText}
            label={t('components.native-chat.notices.copyError', 'Copy error')}
            className="absolute right-0.5 top-0.5"
          />
        </div>
      ) : null}
    </li>
  )
}
