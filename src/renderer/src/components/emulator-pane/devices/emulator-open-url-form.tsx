import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useFieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { parseEmulatorUrl } from '#shared/emulator/emulator-url'
import {
  clearRecentEmulatorUrls,
  readRecentEmulatorUrls,
  rememberEmulatorUrl
} from './emulator-recent-urls'

type EmulatorOpenUrlFormProps = {
  /** Resolves to why the link didn't open, or null once it did. */
  onOpenUrl: (url: string) => Promise<string | null>
  onOpened: () => void
}

export function EmulatorOpenUrlForm({ onOpenUrl, onOpened }: EmulatorOpenUrlFormProps) {
  const t = useTranslate()
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const draftRevisionRef = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [recent, setRecent] = useState(readRecentEmulatorUrls)
  const field = useFieldError(error)
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const changeDraft = (value: string): void => {
    draftRevisionRef.current += 1
    setDraft(value)
    setError(null)
  }

  const open = (raw: string): void => {
    const url = parseEmulatorUrl(raw)
    if (!url) {
      setError(
        t(
          'emulator.openUrl.invalid',
          'Enter a full link without spaces, such as https://example.com or myapp://path.'
        )
      )
      return
    }
    setError(null)
    setOpening(true)
    const submittedRevision = draftRevisionRef.current
    void onOpenUrl(url).then((failure) => {
      setOpening(false)
      const isCurrentDraft = mountedRef.current && draftRevisionRef.current === submittedRevision
      if (failure) {
        if (isCurrentDraft) {
          setError(failure)
        }
        return
      }
      rememberEmulatorUrl(url)
      if (isCurrentDraft) {
        onOpened()
      } else {
        setRecent(readRecentEmulatorUrls())
      }
    })
  }

  return (
    <div className="space-y-3 p-3">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          open(draft)
        }}
      >
        <Label htmlFor={inputId}>{t('emulator.openUrl.label', 'Web link or deep link')}</Label>
        <Input
          id={inputId}
          value={draft}
          onChange={(event) => changeDraft(event.target.value)}
          placeholder="myapp://path"
          spellCheck={false}
          autoComplete="off"
          {...field.props}
        />
        {field.hint}
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={opening}>
            {t('emulator.openUrl.submit', 'Open')}
          </Button>
        </div>
      </form>
      {recent.length > 0 && (
        <div className="space-y-1 border-t border-border pt-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            {t('emulator.openUrl.recent', 'Recent links')}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                clearRecentEmulatorUrls()
                setRecent([])
              }}
            >
              {t('emulator.openUrl.clearRecent', 'Clear')}
            </Button>
          </div>
          {recent.map((url) => (
            <Button
              key={url}
              type="button"
              variant="ghost"
              size="xs"
              className="w-full justify-start"
              title={url}
              disabled={opening}
              onClick={() => {
                changeDraft(url)
                open(url)
              }}
            >
              <span className="truncate">{url}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
