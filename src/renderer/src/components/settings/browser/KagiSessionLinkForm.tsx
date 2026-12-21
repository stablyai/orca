import { useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { Check } from 'lucide-react'
import { normalizeKagiSessionLink } from '../../../../../shared/browser/navigation/browser-url'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
  const { announce, message, clear, statusRegion } = useStatusAnnouncement(1800)
  const browserKagiSessionLink = useAppStoreKey('browserKagiSessionLink')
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
  const [problem, setProblem] = useState<string | null>(null)
  const error = useFieldError(problem)
  const setDraft = (value: string): void => {
    clear()
    setProblem(null)
    setDraftState((current) => ({ ...current, value }))
  }

  const clearLink = (): void => {
    setProblem(null)
    setBrowserKagiSessionLink(null)
    setDraftState(createKagiSessionLinkDraftState(''))
    announce(
      t('auto.components.settings.KagiSessionLinkForm.9f741627a7', 'Kagi session link cleared.')
    )
  }
  const save = (): void => {
    const trimmed = draft.trim()
    if (!trimmed) {
      clearLink()
      return
    }
    const normalized = normalizeKagiSessionLink(trimmed)
    if (!normalized) {
      setProblem(
        t(
          'auto.components.settings.KagiSessionLinkForm.0911d5fa4c',
          'Enter a Kagi private session link from https://kagi.com/search?token=...'
        )
      )
      return
    }
    setBrowserKagiSessionLink(normalized)
    setDraftState(createKagiSessionLinkDraftState(normalized))
    announce(
      t('auto.components.settings.KagiSessionLinkForm.3e5b7c6c25', 'Kagi session link saved.')
    )
  }

  return (
    <form
      className="flex max-w-full flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <p className="max-w-72 text-[11px] leading-snug text-muted-foreground">
        {t(
          'auto.components.settings.KagiSessionLinkForm.81409d9362',
          'Optional private session link for Kagi auth.'
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="password"
          {...error.props}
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
          className="min-w-0 grow basis-52"
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant="outline">
            {message ? <Check className="size-3.5 text-status-success" /> : null}
            {message
              ? draft
                ? t('agentCliUpdate.saved', 'Saved')
                : t('auto.components.settings.GhosttyImportModal.cleared', 'Cleared')
              : t('auto.components.settings.KagiSessionLinkForm.d5c8b94c5b', 'Save')}
          </Button>
          {browserKagiSessionLink ? (
            <Button type="button" size="sm" variant="ghost" onClick={clearLink}>
              {t('auto.components.settings.KagiSessionLinkForm.92f0b4e472', 'Clear')}
            </Button>
          ) : null}
        </div>
      </div>
      {statusRegion}
      {error.hint}
    </form>
  )
}
