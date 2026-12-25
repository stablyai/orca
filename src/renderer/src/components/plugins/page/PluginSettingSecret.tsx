import { useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'

export function PluginSettingSecret({
  id,
  configured,
  disabled,
  maxLength,
  onCommit
}: {
  id: string
  configured: boolean
  disabled: boolean
  maxLength?: number
  onCommit: (value: string | null) => void | boolean | Promise<void | boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const [hasDraft, setHasDraft] = useState(false)
  return (
    <form
      className="flex w-56 items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        const value = input.current?.value
        if (!value || disabled) {
          return
        }
        void (async () => {
          let saved: void | boolean
          try {
            saved = await onCommit(value)
          } catch {
            return
          }
          if (saved === false || !input.current || input.current.value !== value) {
            return
          }
          input.current.value = ''
          setHasDraft(false)
        })()
      }}
    >
      <Input
        id={id}
        ref={input}
        density="compact"
        type="password"
        autoComplete="new-password"
        maxLength={maxLength}
        disabled={disabled}
        onChange={(event) => setHasDraft(event.target.value.length > 0)}
        placeholder={
          configured
            ? t('settings.bots.saved', 'Saved')
            : t('settings.project.secrets.notSet', 'Not set')
        }
      />
      {configured && !hasDraft ? (
        <Button
          variant="ghost-muted"
          size="icon-sm"
          type="button"
          disabled={disabled}
          aria-label={t('settings.project.secrets.removeSecret', 'Remove secret')}
          onClick={() => {
            void Promise.resolve(onCommit(null)).catch(() => undefined)
          }}
        >
          <Trash2 />
        </Button>
      ) : (
        <Button variant="outline" size="sm" type="submit" disabled={disabled || !hasDraft}>
          {t('common.save', 'Save')}
        </Button>
      )}
    </form>
  )
}
