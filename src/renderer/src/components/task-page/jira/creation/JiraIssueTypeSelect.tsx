import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { JiraIssueType } from '../../../../../../shared/jira/jira-types'

export function JiraIssueTypeSelect({
  issueTypes,
  value,
  onChange,
  labelId,
  loading,
  disabled
}: {
  issueTypes: readonly JiraIssueType[]
  value: string | undefined
  onChange: (issueTypeId: string) => void
  labelId: string
  loading: boolean
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v)}
      disabled={disabled || loading || issueTypes.length === 0}
    >
      <SelectTrigger aria-labelledby={labelId}>
        <SelectValue
          placeholder={
            loading
              ? t('auto.components.TaskPage.7d63e2626e', 'Loading...')
              : t('auto.components.TaskPage.ae592fee62', 'Issue type')
          }
        />
      </SelectTrigger>
      <SelectContent>
        {issueTypes.map((issueType) => (
          <SelectItem key={issueType.id} value={issueType.id}>
            {issueType.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
