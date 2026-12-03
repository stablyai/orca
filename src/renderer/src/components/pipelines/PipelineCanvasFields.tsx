import { useId, useState, type ChangeEvent, type FocusEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  decodePipelineJson,
  type PipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'

export function CanvasDisclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="space-y-2 rounded-md border p-3">
      <summary className="cursor-pointer text-sm font-medium">{label}</summary>
      {children}
    </details>
  )
}

export function CanvasTextField({
  label,
  value,
  onChange,
  number,
  multiline,
  code,
  maxLength,
  commitOnBlur,
  invalid,
  help,
  required
}: {
  label: string
  value: string | number
  onChange: (value: string) => void
  number?: boolean
  multiline?: boolean
  code?: boolean
  maxLength?: number
  commitOnBlur?: boolean
  invalid?: boolean
  help?: string
  required?: boolean
}) {
  const id = useId()
  const control = commitOnBlur
    ? {
        defaultValue: value,
        onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          if (event.target.value !== value) {
            onChange(event.target.value)
          }
        }
      }
    : {
        value,
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
          onChange(event.target.value)
      }
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea
          id={id}
          rows={3}
          variant={code ? 'code' : 'default'}
          maxLength={maxLength}
          aria-invalid={invalid || undefined}
          aria-required={required}
          aria-describedby={help ? `${id}-help` : undefined}
          {...control}
        />
      ) : (
        <Input
          id={id}
          density="compact"
          variant={code ? 'code' : 'default'}
          aria-invalid={invalid || undefined}
          aria-required={required}
          aria-describedby={help ? `${id}-help` : undefined}
          inputMode={number ? 'numeric' : undefined}
          maxLength={maxLength}
          {...control}
        />
      )}
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  )
}

export function CanvasChoice<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder,
  disabled,
  invalid,
  diagnosticPath,
  help,
  required
}: {
  label: string
  value: string
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
  diagnosticPath?: string
  help?: string
  required?: boolean
}) {
  const id = useId()
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Select
        required={required}
        disabled={disabled}
        value={value}
        onValueChange={(selected) => {
          const option = options.find(([key]) => key === selected)
          if (option) {
            onChange(option[0])
          }
        }}
      >
        <SelectTrigger
          id={id}
          size="sm"
          className="w-full"
          aria-invalid={invalid || undefined}
          aria-describedby={help ? `${id}-help` : undefined}
          data-pipeline-field={diagnosticPath}
        >
          <SelectValue placeholder={value || placeholder} />
        </SelectTrigger>
        <SelectContent>
          {value && !options.some(([key]) => key === value) && (
            <SelectItem value={value} disabled>
              {value}
            </SelectItem>
          )}
          {options.map(([key, name]) => (
            <SelectItem key={key} value={key}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  )
}

export function CanvasJsonField({
  label,
  value,
  onChange,
  help
}: {
  label: string
  value: PipelineJson
  onChange: (value: PipelineJson) => void
  help?: string
}) {
  const t = useTranslate()
  const id = useId()
  const initial = JSON.stringify(value, null, 2)
  const [text, setText] = useState(initial)
  const [error, setError] = useState('')
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        variant="code"
        rows={3}
        value={text}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
        onChange={(event) => {
          setText(event.target.value)
          setError('')
        }}
      />
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="break-words text-xs text-destructive">
          {error}
        </p>
      )}
      {text !== initial && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            try {
              const parsed = decodePipelineJson(text)
              onChange(parsed)
              setText(JSON.stringify(parsed, null, 2))
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause))
            }
          }}
        >
          {t('pipelines.canvas.applyField', 'Apply field')}
        </Button>
      )}
    </div>
  )
}

export function canvasNumber(value: string): string | number {
  const number = Number(value)
  return /^\d+$/.test(value) && Number.isSafeInteger(number) ? number : value
}
