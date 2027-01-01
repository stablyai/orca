import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_TOOL_ENV_NAME_PATTERN, BOT_TOOL_HEADER_NAME_PATTERN } from '#shared/bot-tools'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { Eye, EyeOff, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/class-names'
import { hasSavedValue, type SecretDraft } from '#shared/bots/tools/bot-tool-draft'

// A saved value in a dense row: hidden, but plainly there.
const SAVED_DOTS = '\u2022'.repeat(16)

export function BotToolSecretRows({
  rows,
  kind,
  onChange,
  locked = false,
  dense = false,
  configKeepsLines = false
}: {
  rows: SecretDraft[]
  kind: 'header' | 'variable'
  onChange: (rows: SecretDraft[]) => void
  /** Settings' form: a lock on saved values. */
  locked?: boolean
  /** 28 px fields, as a settings card's launch fields. */
  dense?: boolean
  /** The form above also takes a JSON config; another form would change who can use the key. */
  configKeepsLines?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const secretKind = kind === 'header' ? 'header' : 'env'
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set())
  /** By row id, the start of a pasted value that had several lines, as a one-line input holds it. */
  const [joinedPastes, setJoinedPastes] = useState<Record<string, string>>({})
  const update = (index: number, changes: Partial<SecretDraft>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...changes } : row)))
  const toggleReveal = (id: string) =>
    setRevealed((current) => {
      const next = new Set(current)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  const hasSaved = rows.some((row) => hasSavedValue(row, secretKind))
  const showHint = hasSaved

  return (
    <div className="space-y-2">
      {rows.map((row, index) => {
        const isRevealed = revealed.has(row.id)
        const saved = hasSavedValue(row, secretKind)
        const joinedPaste = joinedPastes[row.id]
        const showLock = locked && saved && row.value === ''
        return (
          <div
            key={row.id}
            className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_1fr_auto]"
          >
            <Input
              variant="code"
              className={cn('min-w-0 flex-1', dense && 'h-7')}
              aria-label={
                kind === 'header'
                  ? t('settings.bots.tools.details.headerName', 'header name {{index}}', {
                      index: index + 1
                    })
                  : t('settings.bots.tools.details.variableName', 'variable name {{index}}', {
                      index: index + 1
                    })
              }
              value={row.key}
              maxLength={256}
              aria-invalid={
                row.key !== '' &&
                !(
                  kind === 'header' ? BOT_TOOL_HEADER_NAME_PATTERN : BOT_TOOL_ENV_NAME_PATTERN
                ).test(row.key)
              }
              onChange={(event) => update(index, { key: event.target.value })}
              placeholder={t('settings.bots.tools.details.keyPlaceholder', 'Name')}
            />
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                variant="code"
                data-secret-value=""
                className={cn('min-w-0 flex-1', dense && 'h-7')}
                type={isRevealed ? 'text' : 'password'}
                autoComplete="new-password"
                aria-label={
                  kind === 'header'
                    ? t('settings.bots.tools.details.headerValue', 'header value {{index}}', {
                        index: index + 1
                      })
                    : t('settings.bots.tools.details.variableValue', 'variable value {{index}}', {
                        index: index + 1
                      })
                }
                value={row.value}
                maxLength={4096}
                aria-invalid={row.key !== '' && !saved && row.value === ''}
                onChange={(event) => update(index, { value: event.target.value })}
                onPaste={(event) => {
                  const text = event.clipboardData.getData('text').trim()
                  const joined = text.replace(/\r\n|\r|\n/g, ' ')
                  if (joined !== text) {
                    setJoinedPastes((current) => ({ ...current, [row.id]: joined.slice(0, 64) }))
                  }
                }}
                placeholder={
                  saved && dense
                    ? SAVED_DOTS
                    : saved
                      ? t(
                          'settings.bots.tools.details.savedPlaceholder',
                          'Saved value · enter to replace'
                        )
                      : t('settings.bots.tools.details.valuePlaceholder', 'Value')
                }
              />
              {showLock ? (
                <Lock
                  aria-hidden
                  className="pointer-events-none size-3.5 shrink-0 text-muted-foreground"
                />
              ) : null}
              <Button
                type="button"
                variant="muted-field-icon"
                size="icon-xs"
                aria-label={
                  isRevealed
                    ? t('settings.bots.tools.details.hideValue', 'Hide value')
                    : t('settings.bots.tools.details.showValue', 'Show value')
                }
                aria-pressed={isRevealed}
                onClick={() => toggleReveal(row.id)}
              >
                {isRevealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </Button>
            </div>
            <Button
              type="button"
              variant="ghost"
              className="justify-self-end"
              size={dense ? 'xs' : 'sm'}
              aria-label={
                kind === 'header'
                  ? t('settings.bots.tools.details.removeHeader', 'Remove header {{index}}', {
                      index: index + 1
                    })
                  : t('settings.bots.tools.details.removeVariable', 'Remove variable {{index}}', {
                      index: index + 1
                    })
              }
              onClick={() => {
                setRevealed((current) => {
                  if (!current.has(row.id)) {
                    return current
                  }
                  const next = new Set(current)
                  next.delete(row.id)
                  return next
                })
                onChange(rows.filter((_, i) => i !== index))
              }}
            >
              {t('settings.bots.tools.details.remove', 'Remove')}
            </Button>
            {kind === 'variable' && joinedPaste && row.value.includes(joinedPaste) ? (
              <p role="status" className="text-xs text-muted-foreground sm:col-span-3">
                {configKeepsLines
                  ? t(
                      'settings.bots.tools.details.pasteJoinedUseConfig',
                      'Line breaks were replaced with spaces. To keep them, paste the server as a JSON config above.'
                    )
                  : t(
                      'settings.bots.tools.details.pasteJoined',
                      'Line breaks were replaced with spaces.'
                    )}
              </p>
            ) : null}
          </div>
        )
      })}
      <Button
        type="button"
        variant="link"
        size="inlineText"
        onClick={() => onChange([...rows, { id: createBrowserUuid(), key: '', value: '' }])}
      >
        {kind === 'header'
          ? t('settings.bots.tools.details.addHeader', '+ Add header')
          : t('settings.bots.tools.details.addVariable', '+ Add variable')}
      </Button>
      {showHint ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.bots.tools.details.secretsHint',
            'Saved values stay private. Leave a saved value blank to keep it, enter a value to replace it, or remove its row to delete it.'
          )}
        </p>
      ) : null}
    </div>
  )
}
