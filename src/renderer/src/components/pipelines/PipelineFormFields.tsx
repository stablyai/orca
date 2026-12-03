import { useId, type ReactNode } from 'react'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/class-names'

export function PipelineTextField({
  label,
  value,
  onChange,
  multiline,
  invalid,
  ...props
}: {
  label: string
  value: string
  onChange: (value: string) => void
  multiline?: boolean
  invalid?: boolean
  maxLength?: number
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea
          id={id}
          aria-invalid={invalid || undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          {...props}
        />
      ) : (
        <Input
          id={id}
          aria-invalid={invalid || undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          {...props}
        />
      )}
    </div>
  )
}
export function PipelineSelectField({
  label,
  value,
  options,
  onChange,
  disabled,
  invalid,
  diagnosticPath
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  disabled?: boolean
  invalid?: boolean
  diagnosticPath?: string
}) {
  const id = useId()
  const choices =
    options.some((option) => option.value === value) || !value
      ? options
      : [...options, { value, label: value }]
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value || undefined} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={invalid || undefined}
          data-pipeline-field={diagnosticPath}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
export function PipelineToggle({
  checked,
  invalid,
  onChange,
  children
}: {
  checked: boolean
  invalid?: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        checked={checked}
        aria-invalid={invalid || undefined}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <Label htmlFor={id}>
        <span className={cn(invalid && 'text-destructive')}>{children}</span>
      </Label>
    </div>
  )
}
