// Inline editor for creating or updating one Feishu/Lark group's main-chat regex trigger.
import React from 'react'
import { Loader2, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { validateLarkGroupRegexPattern } from '#shared/lark/lark-group-regex-matcher'
import { describeLarkGroupRegexError } from './lark-group-regex-copy'

export type LarkGroupRegexEditTarget = {
  sessionId: number
  chatId: string
  chatName?: string
  draft: string
  touched: boolean
  initialEnabled: boolean
  isNew: boolean
}

export function LarkGroupRegexRuleEditor(props: {
  target: LarkGroupRegexEditTarget
  saving: boolean
  saveError: string | null
  onDraftChange: (draft: string) => void
  onTouch: () => void
  onClearSaveError: () => void
  onSave: (pattern: string, enabled: boolean) => void
  onCancel: () => void
}): React.JSX.Element {
  const { target, saving, saveError, onDraftChange, onTouch, onClearSaveError, onSave, onCancel } =
    props
  const t = useTranslate()
  const { draft, touched } = target

  const validation = validateLarkGroupRegexPattern(draft)
  const validationError =
    !validation.ok && (touched || draft.length > 0)
      ? describeLarkGroupRegexError(validation.code, t)
      : null
  const shownError = validationError ?? saveError
  const canSave = validation.ok && !saving
  const label = target.chatName?.trim() || target.chatId

  const submit = (): void => {
    onTouch()
    if (!validation.ok || saving) {
      return
    }
    onSave(validation.pattern, target.isNew ? true : target.initialEnabled)
  }

  return (
    <div
      data-inset-row=""
      className="space-y-2 bg-accent/25 px-3 py-2.5 text-xs"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !saving) {
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="flex size-5.5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
        >
          <Users className="size-3" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-foreground">{label}</p>
          {target.chatName && target.chatName !== target.chatId ? (
            <p className="truncate font-mono text-2xs text-muted-foreground">{target.chatId}</p>
          ) : null}
        </div>
      </div>

      <div className="space-y-1.5">
        <Input
          autoFocus
          variant="code"
          density="compact"
          value={draft}
          disabled={saving}
          aria-label={t('bots.lark.regexTriggers.patternLabel', 'Trigger regex pattern')}
          aria-invalid={shownError !== null}
          placeholder={t(
            'bots.lark.regexTriggers.patternPlaceholder',
            '^(alert|incident|oncall)\\b'
          )}
          onChange={(event) => {
            onDraftChange(event.target.value)
            if (saveError) {
              onClearSaveError()
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submit()
            }
          }}
        />
        {shownError ? (
          <p role="alert" className="text-xs leading-4 text-destructive">
            {shownError}
          </p>
        ) : (
          <p className="text-xs leading-4 text-muted-foreground">
            {t(
              'bots.lark.regexTriggers.patternHelp',
              'Case-insensitive match on normal group main-chat text. Supports Chinese, anchors (^, $), and alternation (|).'
            )}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" disabled={saving} onClick={onCancel}>
          {t('bots.lark.regexTriggers.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="xs" disabled={!canSave} onClick={submit}>
          {saving ? <Loader2 className="size-3 animate-spin" /> : null}
          {t('bots.lark.regexTriggers.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
