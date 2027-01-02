import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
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
  getSelectedJiraCreateOptions,
  isJiraMultiSelectCreateField,
  isJiraMultilineCreateField
} from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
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
  if (isJiraMultiSelectCreateField(field)) {
    const options = field.allowedValues ?? []
    const selectedOptions = getSelectedJiraCreateOptions(field, value)
    const selectedKeys = new Set(
      selectedOptions.map((option) => option.id ?? option.value ?? option.name ?? '')
    )
    const summaryLabel = selectedOptions.map(getJiraCreateAllowedValueLabel).join(', ')
    const handleToggle = (key: string, checked: boolean): void => {
      const next = new Set(selectedKeys)
      if (checked) {
        next.add(key)
      } else {
        next.delete(key)
      }
      const keys = options
        .map((option) => option.id ?? option.value ?? option.name ?? '')
        .filter((optionKey) => optionKey !== '' && next.has(optionKey))
      onChange(keys.length > 0 ? JSON.stringify(keys) : '')
    }
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-labelledby={labelId}
            disabled={disabled}
            className="h-9 w-full justify-between px-3 font-normal"
          >
            <span className={cn('min-w-0 truncate', !summaryLabel && 'text-muted-foreground')}>
              {summaryLabel ||
                t('auto.components.TaskPage.1f0fce91e3', 'Select {{value0}}', {
                  value0: field.name
                })}
            </span>
            <ChevronDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="scrollbar-sleek max-h-60 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto"
        >
          {options.map((allowed) => {
            const optionValue = allowed.id ?? allowed.value ?? allowed.name ?? ''
            return optionValue ? (
              <DropdownMenuCheckboxItem
                key={optionValue}
                checked={selectedKeys.has(optionValue)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) => handleToggle(optionValue, checked === true)}
              >
                {getJiraCreateAllowedValueLabel(allowed)}
              </DropdownMenuCheckboxItem>
            ) : null
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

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
