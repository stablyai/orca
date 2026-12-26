// Inline editor for creating or updating one Feishu/Lark group's main-chat regex trigger.
import React, { useEffect, useRef } from 'react'
import { Loader2, RefreshCw, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { validateLarkGroupRegexPattern } from '#shared/lark/lark-group-regex-matcher'
import { describeLarkGroupRegexError } from './lark-group-regex-copy'
import { useLarkRegexEscapeGuard } from './lark-group-regex-escape-guard'

export type LarkGroupRegexEditTarget = {
  sessionId: number
  chatId: string
  chatName?: string
  ruleId?: string
  initialPattern?: string
  draft: string
  touched: boolean
  isNew: boolean
}

export function LarkGroupRegexRuleEditor(props: {
  target: LarkGroupRegexEditTarget
  saving: boolean
  saveError: string | null
  onRefresh?: () => void
  onDraftChange: (draft: string) => void
  onTouch: () => void
  onClearSaveError: () => void
  onSave: (pattern: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const {
    target,
    saving,
    saveError,
    onRefresh,
    onDraftChange,
    onTouch,
    onClearSaveError,
    onSave,
    onCancel
  } = props
  const t = useTranslate()
  const editorRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const wasSavingRef = useRef(saving)
  const { draft, touched } = target

  useLarkRegexEscapeGuard(editorRef, saving, onCancel)

  useEffect(() => {
    // Disabling the input during save drops focus to body; return focus after failure unless the user moved elsewhere.
    if (wasSavingRef.current && !saving) {
      const root = editorRef.current
      const doc = root?.ownerDocument
      const active = doc?.activeElement
      if (
        root?.isConnected &&
        root.closest('[hidden]') === null &&
        (!active || active === doc?.body || active === doc?.documentElement)
      ) {
        inputRef.current?.focus({ preventScroll: true })
      }
    }
    wasSavingRef.current = saving
  }, [saving])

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
    onSave(validation.pattern)
  }

  return (
    <div ref={editorRef} data-inset-row="" className="space-y-2 bg-accent/25 px-3 py-2.5 text-xs">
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
          ref={inputRef}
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
          <div className="flex items-start gap-2">
            <p role="alert" className="min-w-0 flex-1 text-xs leading-4 text-destructive">
              {shownError}
            </p>
            {!validationError && onRefresh ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={onRefresh}
              >
                <RefreshCw className="size-3" />
                {t('bots.lark.regexTriggers.refresh', 'Refresh')}
              </Button>
            ) : null}
          </div>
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
