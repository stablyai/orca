import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  SOFT_USAGE_CAP_MAX_PERCENT,
  SOFT_USAGE_CAP_MIN_PERCENT,
  type AccountSoftUsageCap
} from '#shared/settings/soft-usage-caps'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import type { AccountsPaneSoftUsageCaps, SoftUsageCapTarget } from './accounts-pane-types'
import { submitSoftUsageCapChange } from './soft-usage-cap-submit'

function parsePercentField(raw: string): { valid: boolean; value: number | undefined } {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { valid: true, value: undefined }
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, value: undefined }
  }
  const parsed = Number.parseInt(trimmed, 10)
  if (parsed < SOFT_USAGE_CAP_MIN_PERCENT || parsed > SOFT_USAGE_CAP_MAX_PERCENT) {
    return { valid: false, value: undefined }
  }
  return { valid: true, value: parsed }
}

function AccountSoftUsageCapForm({
  target,
  saveUnavailable,
  onSavingChange,
  onClose,
  onSave
}: {
  target: SoftUsageCapTarget
  saveUnavailable: boolean
  onSavingChange: (saving: boolean) => void
  onClose: () => void
  onSave: (cap: AccountSoftUsageCap | null) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const sessionId = useId()
  const weeklyId = useId()
  const [sessionInput, setSessionInput] = useState(() =>
    target.cap?.sessionPercent !== undefined ? String(target.cap.sessionPercent) : ''
  )
  const [weeklyInput, setWeeklyInput] = useState(() =>
    target.cap?.weeklyPercent !== undefined ? String(target.cap.weeklyPercent) : ''
  )
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const sessionParsed = parsePercentField(sessionInput)
  const weeklyParsed = parsePercentField(weeklyInput)
  const hasExisting =
    target.cap?.sessionPercent !== undefined || target.cap?.weeklyPercent !== undefined
  const hasError = !sessionParsed.valid || !weeklyParsed.valid
  const invalidMessage = t(
    'accounts.softCap.invalidPercent',
    'Enter a whole percentage between 1 and 99, or leave blank for 100%.'
  )
  const unavailableMessage = t(
    'accounts.softCap.unavailableError',
    'Turn on automatic account switching to save soft usage caps.'
  )
  const fallbackErrorMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )

  const runSave = (cap: AccountSoftUsageCap | null): void => {
    void submitSoftUsageCapChange({
      cap,
      saveUnavailable,
      unavailableMessage,
      fallbackErrorMessage,
      isCurrent: () => mountedRef.current,
      isSaving: () => savingRef.current,
      setSaving: (next) => {
        savingRef.current = next
        setSaving(next)
        onSavingChange(next)
      },
      setSaveError,
      onSave,
      onClose
    })
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (hasError) {
      return
    }
    const nextCap: AccountSoftUsageCap = {
      ...(sessionParsed.value !== undefined ? { sessionPercent: sessionParsed.value } : {}),
      ...(weeklyParsed.value !== undefined ? { weeklyPercent: weeklyParsed.value } : {})
    }
    runSave(
      nextCap.sessionPercent !== undefined || nextCap.weeklyPercent !== undefined ? nextCap : null
    )
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t('accounts.softCap.dialogTitle', 'Soft usage cap')}</DialogTitle>
        <DialogDescription>
          {t(
            'accounts.softCap.dialogDescription',
            'Switch away from {{account}} when usage reaches a threshold (1–99%). Leave blank to use the default 100% limit.',
            { account: target.label }
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor={sessionId} variant="dialog-field">
            {t('accounts.softCap.sessionLabel', '5-hour session cap (%)')}
          </Label>
          <Input
            id={sessionId}
            type="number"
            inputMode="numeric"
            min={SOFT_USAGE_CAP_MIN_PERCENT}
            max={SOFT_USAGE_CAP_MAX_PERCENT}
            step={1}
            density="compact"
            placeholder="100"
            value={sessionInput}
            disabled={saving}
            aria-invalid={!sessionParsed.valid || undefined}
            onChange={(event) => {
              setSessionInput(event.target.value)
              setSaveError(null)
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={weeklyId} variant="dialog-field">
            {t('accounts.softCap.weeklyLabel', 'Weekly cap (%)')}
          </Label>
          <Input
            id={weeklyId}
            type="number"
            inputMode="numeric"
            min={SOFT_USAGE_CAP_MIN_PERCENT}
            max={SOFT_USAGE_CAP_MAX_PERCENT}
            step={1}
            density="compact"
            placeholder="100"
            value={weeklyInput}
            disabled={saving}
            aria-invalid={!weeklyParsed.valid || undefined}
            onChange={(event) => {
              setWeeklyInput(event.target.value)
              setSaveError(null)
            }}
          />
        </div>
        {hasError ? (
          <p role="alert" className="text-xs text-destructive">
            {invalidMessage}
          </p>
        ) : saveUnavailable ? (
          <p role="alert" className="text-xs text-destructive">
            {unavailableMessage}
          </p>
        ) : saveError ? (
          <p role="alert" className="text-xs text-destructive">
            {saveError}
          </p>
        ) : null}
      </div>
      <DialogFooter className="sm:justify-between">
        <div>
          {hasExisting ? (
            <Button
              type="button"
              variant="ghost"
              disabled={saveUnavailable || saving}
              onClick={() => runSave(null)}
            >
              {t('accounts.softCap.clear', 'Clear cap')}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
            {t('accounts.softCap.cancel', 'Cancel')}
          </Button>
          <Button type="submit" disabled={hasError || saveUnavailable || saving}>
            {t('accounts.softCap.save', 'Save')}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function useSoftUsageCapDialogState(accountOwnerKey: string): {
  target: SoftUsageCapTarget | null
  setTarget: Dispatch<SetStateAction<SoftUsageCapTarget | null>>
  close: (closingTarget?: SoftUsageCapTarget) => void
} {
  const [session, setSession] = useState<{ ownerKey: string; target: SoftUsageCapTarget } | null>(
    null
  )
  const target = session?.ownerKey === accountOwnerKey ? session.target : null
  const setTarget: Dispatch<SetStateAction<SoftUsageCapTarget | null>> = (next) =>
    setSession((current) => {
      const active = current?.ownerKey === accountOwnerKey ? current.target : null
      const resolved = typeof next === 'function' ? next(active) : next
      return resolved ? { ownerKey: accountOwnerKey, target: resolved } : null
    })
  const close = (closingTarget?: SoftUsageCapTarget): void =>
    setTarget((current) =>
      !closingTarget ||
      (current?.provider === closingTarget.provider && current?.id === closingTarget.id)
        ? null
        : current
    )
  return { target, setTarget, close }
}

export function AccountSoftUsageCapDialog({
  target,
  softUsageCaps,
  onClose
}: {
  target: SoftUsageCapTarget | null
  softUsageCaps: AccountsPaneSoftUsageCaps | undefined
  onClose: (closingTarget?: SoftUsageCapTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const targetKey = target
    ? `${target.provider}:${target.id}:${target.cap?.sessionPercent ?? ''}:${target.cap?.weeklyPercent ?? ''}`
    : null
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const isBusy = targetKey !== null && savingKey === targetKey
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !isBusy) {
          onClose(target ?? undefined)
        }
      }}
    >
      <DialogContent busy={isBusy} className="sm:max-w-sm">
        {target && targetKey ? (
          <AccountSoftUsageCapForm
            key={targetKey}
            target={target}
            saveUnavailable={!softUsageCaps}
            onSavingChange={(next) =>
              setSavingKey((current) => (next ? targetKey : current === targetKey ? null : current))
            }
            onClose={() => onClose(target)}
            onSave={async (cap) => {
              if (!softUsageCaps) {
                throw new Error(
                  t(
                    'accounts.softCap.unavailableError',
                    'Turn on automatic account switching to save soft usage caps.'
                  )
                )
              }
              await softUsageCaps.set(target.provider, target.id, cap)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
