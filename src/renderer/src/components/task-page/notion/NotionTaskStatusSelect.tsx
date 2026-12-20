import { LoaderCircle } from 'lucide-react'
import type { NotionTaskStatusControl } from '../../../../../shared/notion/notion-write-back'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'

export function NotionTaskStatusSelect({
  control,
  pending,
  onChange
}: {
  control: NotionTaskStatusControl
  pending: boolean
  onChange: (optionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex items-center gap-1.5">
      <Select value={control.currentOptionId ?? ''} onValueChange={onChange} disabled={pending}>
        <SelectTrigger size="xs" aria-label={t('auto.components.TaskPage.notionStatus', 'Status')}>
          <SelectValue placeholder={t('auto.components.TaskPage.notionNoStatus', 'No status')} />
        </SelectTrigger>
        <SelectContent>
          {control.options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
    </span>
  )
}
