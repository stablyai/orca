import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

/** One confirm frame for every fleet action: Cancel stays quiet, the action is the primary button. */
export function FleetDialogFrame({
  title,
  description,
  confirmLabel,
  busy,
  disabled,
  destructive,
  onConfirm,
  onClose,
  children
}: {
  title: string
  description?: string
  confirmLabel: string
  busy: boolean
  disabled?: boolean
  destructive?: boolean
  onConfirm: () => void
  onClose: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t('fleet.dialog.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={busy || disabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A labelled number field; empty means "no limit". */
export function FleetNumberField({
  label,
  value,
  onChange,
  hint
}: {
  label: string
  value: string
  onChange: (value: string) => void
  hint?: string
}): React.JSX.Element {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <Input
        type="number"
        min={0}
        inputMode="decimal"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

/** "" is no limit (null); otherwise a non-negative number, or undefined when unreadable. */
export function readLimit(text: string, scale = 1): number | null | undefined {
  if (text.trim() === '') {
    return null
  }
  const value = Number(text)
  return Number.isFinite(value) && value >= 0 ? Math.round(value * scale * 100) / 100 : undefined
}
