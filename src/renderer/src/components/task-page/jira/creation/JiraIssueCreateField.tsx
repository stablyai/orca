import { Input } from '@/components/ui/input'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  getJiraCreateAllowedValueLabel,
  isJiraMultilineCreateField
} from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { useTranslate } from '@/i18n/use-translate'
import type { JiraCreateField } from '#shared/jira/jira-types'

/** A required custom field edited as a choice when Jira lists allowed values, else as text. */
export function JiraIssueCreateField({
  field,
  value,
  onChange,
  labelId,
  disabled
}: {
  field: JiraCreateField
  value: string
  onChange: (value: string) => void
  labelId: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const isArray = field.schema?.type === 'array'
  if (field.allowedValues?.length && !isArray) {
    return (
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue
            placeholder={t('auto.components.TaskPage.1f0fce91e3', 'Select {{value0}}', {
              value0: field.name
            })}
          />
        </SelectTrigger>
        <SelectContent>
          {field.allowedValues.map((allowed) => {
            const optionValue = allowed.id ?? allowed.value ?? allowed.name ?? ''
            return optionValue ? (
              <SelectItem key={optionValue} value={optionValue}>
                {getJiraCreateAllowedValueLabel(allowed)}
              </SelectItem>
            ) : null
          })}
        </SelectContent>
      </Select>
    )
  }

  const placeholder = isArray
    ? t('auto.components.TaskPage.56cdb413a2', 'Comma-separated values')
    : t('auto.components.TaskPage.919a20dd5b', 'Enter {{value0}}', { value0: field.name })
  if (isJiraMultilineCreateField(field)) {
    return (
      <Textarea
        aria-labelledby={labelId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        rows={6}
        className="max-h-60 resize-none"
        disabled={disabled}
      />
    )
  }
  return (
    <Input
      aria-labelledby={labelId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      type={field.schema?.type === 'number' ? 'number' : 'text'}
      placeholder={placeholder}
      disabled={disabled}
    />
  )
}
