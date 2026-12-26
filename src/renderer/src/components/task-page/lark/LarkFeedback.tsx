import type { LarkError } from '#shared/work-items/lark-tasks'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function larkErrorText(error: LarkError, t: Translate): string {
  switch (error) {
    case 'desktop':
      return t('larkTasks.desktop', 'Open Lark tasks in the desktop app.')
    case 'missing-cli':
      return t(
        'larkTasks.install',
        'Install lark-cli on this computer and make sure it is on PATH.'
      )
    case 'login':
      return t(
        'larkTasks.login',
        'Check the active account with lark-cli auth status. Sign in with lark-cli auth login and refresh.'
      )
    case 'permission':
      return t('larkTasks.access', 'Check task permissions for your current lark-cli account.')
    case 'not-found':
      return t(
        'larkTasks.missing',
        'This item is no longer available. Refresh or choose another task list.'
      )
    case 'failed':
      return t(
        'larkTasks.failed',
        'The Lark request failed. Check your connection and lark-cli session.'
      )
  }
}

export function LarkFeedback({ error, retry }: { error?: LarkError; retry: () => void }) {
  const t = useTranslate()
  if (!error) {
    return (
      <div role="status" className="flex justify-center p-4 text-muted-foreground">
        <LoadingSpinner className="size-4" />
      </div>
    )
  }
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-2 p-4 text-center text-xs text-muted-foreground"
    >
      {larkErrorText(error, t)}
      {error !== 'desktop' && (
        <Button size="xs" variant="outline" onClick={retry}>
          {t('larkTasks.retry', 'Try again')}
        </Button>
      )}
    </div>
  )
}

export function MoreLarkRows({
  page
}: {
  page: { pending: boolean; error?: LarkError; cursor?: string; load: () => void }
}) {
  const t = useTranslate()
  if (page.pending || page.error) {
    return <LarkFeedback error={page.error} retry={page.load} />
  }
  return page.cursor ? (
    <Button variant="ghost" className="w-full" size="sm" onClick={page.load}>
      {t('larkTasks.more', 'Load more')}
    </Button>
  ) : null
}
