import { useState } from 'react'
import { toast } from 'sonner'
import { normalizeKagiSessionLink } from '../../../../../shared/browser/navigation/browser-url'
import { useAppStore } from '../../../store/index'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export type KagiSessionLinkDraftState = {
  persisted: string
  value: string
}

export function createKagiSessionLinkDraftState(persisted: string): KagiSessionLinkDraftState {
  return {
    persisted,
    value: persisted
  }
}

export function resolveKagiSessionLinkDraftState(
  state: KagiSessionLinkDraftState,
  persisted: string
): KagiSessionLinkDraftState {
  return state.persisted === persisted ? state : createKagiSessionLinkDraftState(persisted)
}

export function KagiSessionLinkForm(): React.JSX.Element {
  const t = useTranslate()
  const browserKagiSessionLink = useAppStore((s) => s.browserKagiSessionLink)
  const setBrowserKagiSessionLink = appStoreActions.setBrowserKagiSessionLink
  const persistedDraft = browserKagiSessionLink ?? ''
  const [draftState, setDraftState] = useState(() =>
    createKagiSessionLinkDraftState(persistedDraft)
  )
  const resolvedDraftState = resolveKagiSessionLinkDraftState(draftState, persistedDraft)

  // Keep the secret in a masked draft and reconcile external changes before commit; typing must not overwrite it immediately.
  if (resolvedDraftState !== draftState) {
    setDraftState(resolvedDraftState)
  }
  const draft = resolvedDraftState.value
  const setDraft = (value: string): void => {
    setDraftState((current) => ({ ...current, value }))
  }

  const save = (): void => {
    const trimmed = draft.trim()
    if (!trimmed) {
      setBrowserKagiSessionLink(null)
      setDraftState(createKagiSessionLinkDraftState(''))
      toast.success(
        t('auto.components.settings.KagiSessionLinkForm.9f741627a7', 'Kagi session link cleared.')
      )
      return
    }
    const normalized = normalizeKagiSessionLink(trimmed)
    if (!normalized) {
      toast.error(
        t(
          'auto.components.settings.KagiSessionLinkForm.0911d5fa4c',
          'Enter a Kagi private session link from https://kagi.com/search?token=...'
        )
      )
      return
    }
    setBrowserKagiSessionLink(normalized)
    setDraftState(createKagiSessionLinkDraftState(normalized))
    toast.success(
      t('auto.components.settings.KagiSessionLinkForm.3e5b7c6c25', 'Kagi session link saved.')
    )
  }

  return (
    <form
      className="flex flex-col items-end gap-1.5 group-data-[compact]/settings-shell:max-w-full"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <p className="max-w-72 text-right text-[11px] leading-snug text-muted-foreground">
        {t(
          'auto.components.settings.KagiSessionLinkForm.81409d9362',
          'Optional private session link for Kagi auth.'
        )}
      </p>
      {/* Compact: the row and form stay inside the card so the 288px field shrinks and Save wraps below. */}
      <div className="flex items-center gap-2 group-data-[compact]/settings-shell:max-w-full group-data-[compact]/settings-shell:justify-end">
        <Input
          type="password"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t(
            'auto.components.settings.KagiSessionLinkForm.e383683485',
            'https://kagi.com/search?token=...'
          )}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          aria-label={t(
            'auto.components.settings.KagiSessionLinkForm.ff450194cd',
            'Kagi private session link'
          )}
          className="h-7 w-72 text-xs"
        />
        <Button type="submit" size="sm" variant="outline" className="h-7 text-xs">
          {t('auto.components.settings.KagiSessionLinkForm.d5c8b94c5b', 'Save')}
        </Button>
        {browserKagiSessionLink ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => {
              setBrowserKagiSessionLink(null)
              setDraftState(createKagiSessionLinkDraftState(''))
              toast.success(
                t(
                  'auto.components.settings.KagiSessionLinkForm.9f741627a7',
                  'Kagi session link cleared.'
                )
              )
            }}
          >
            {t('auto.components.settings.KagiSessionLinkForm.92f0b4e472', 'Clear')}
          </Button>
        ) : null}
      </div>
    </form>
  )
}
