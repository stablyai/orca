import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { WecomTask } from '../../../../../shared/wecom/wecom-smartsheet'

export function WecomTaskDetail({
  task,
  url,
  onClose
}: {
  task: WecomTask | null
  url: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openModal = useAppStore((state) => state.openModal)
  return (
    <Sheet
      open={task !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{task?.title}</SheetTitle>
          <SheetDescription>{t('tasks.wecom.name', 'WeCom smart sheet')}</SheetDescription>
        </SheetHeader>
        <dl className="scrollbar-sleek flex min-h-0 flex-col gap-3 overflow-y-auto px-4">
          {Object.entries(task?.fields ?? {}).map(([name, value]) => (
            <div key={name}>
              <dt className="text-xs text-muted-foreground">{name}</dt>
              <dd className="whitespace-pre-wrap break-words text-sm">{value || '—'}</dd>
            </div>
          ))}
        </dl>
        <div className="flex gap-2 px-4">
          <Button
            size="sm"
            onClick={() => {
              if (!task) {
                return
              }
              openModal('new-workspace-composer', {
                prefilledName: task.title,
                initialNote: [
                  task.title,
                  ...Object.entries(task.fields).map(([name, value]) => `${name}: ${value}`),
                  url
                ].join('\n\n'),
                telemetrySource: 'sidebar'
              })
              onClose()
            }}
          >
            {t('tasks.wecom.createWorkspace', 'Create workspace')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void window.api.shell.openUrl(url)
            }}
          >
            {t('tasks.wecom.openSheet', 'Open smart sheet')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}
