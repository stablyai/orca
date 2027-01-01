// The optional address of a company's own server, typed behind Advanced; closed until asked for.
import React, { useId } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function AdvancedAddressField(p: {
  label: string
  placeholder: string
  hint: string
  error: string | null
  /** Shown in place of the field: why no address can be typed here. */
  unavailable?: string | null
  value: string
  onValue: (value: string) => void
  expanded: boolean
  onExpanded: (expanded: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fieldId = useId()
  const hintId = useId()
  return (
    <>
      <Button
        type="button"
        variant="disclosure"
        size="sm"
        aria-expanded={p.expanded}
        aria-controls={hintId}
        onClick={() => p.onExpanded(!p.expanded)}
        className="-ml-2"
      >
        {t('bots.apps.mcp.advanced', 'Advanced')}
        <ChevronDown className={cn('size-4 transition-transform', p.expanded && 'rotate-180')} />
      </Button>
      {p.expanded && p.unavailable ? (
        <p id={hintId} className="mt-1.5 text-xs text-muted-foreground">
          {p.unavailable}
        </p>
      ) : p.expanded ? (
        <div className="mt-3">
          <Label htmlFor={fieldId} className="mb-1.5">
            {p.label}
          </Label>
          <Input
            id={fieldId}
            className="w-full max-w-64"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder={p.placeholder}
            value={p.value}
            aria-invalid={p.error !== null}
            aria-describedby={hintId}
            onChange={(event) => p.onValue(event.target.value)}
          />
          <p
            id={hintId}
            role={p.error ? 'alert' : undefined}
            className={cn(
              'mt-1.5 text-xs break-words',
              p.error ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {p.error ?? p.hint}
          </p>
        </div>
      ) : null}
    </>
  )
}
