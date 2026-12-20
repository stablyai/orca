import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function TaskPageNotionContent({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  const t = useTranslate()
  const { hideTaskSource } = model
  return (
    <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
      <NotionIcon className="mb-4 size-8 text-muted-foreground/60" />
      <p className="text-base font-medium text-foreground">
        {t('auto.components.TaskPage.notionNotConnected', 'Notion is not connected')}
      </p>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        {t(
          'auto.components.TaskPage.notionConnectUnavailable',
          'Connecting Notion is not available yet.'
        )}
      </p>
      <Button variant="outline" className="mt-5" onClick={() => hideTaskSource('notion', 'Notion')}>
        {t('auto.components.TaskPage.hideNotion', 'Hide Notion')}
      </Button>
    </div>
  )
}
