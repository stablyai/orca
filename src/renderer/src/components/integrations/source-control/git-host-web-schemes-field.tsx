import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatGitHostWebSchemesText,
  parseGitHostWebSchemesText
} from './git-host-web-schemes-text'

export function GitHostWebSchemesField(): React.JSX.Element {
  const t = useTranslate()
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const schemes = useAppStoreKey('settings', (settings) => settings?.gitHostWebSchemes)
  const [draft, setDraft] = useState(() => formatGitHostWebSchemesText(schemes))
  const [saveFailed, setSaveFailed] = useState(false)
  const dirtyRef = useRef(false)
  const draftRef = useRef(draft)
  const saveSeqRef = useRef(0)
  const pendingSavesRef = useRef(0)
  const awaitingPublicationRef = useRef<{ seq: number; text: string } | null>(null)

  // A completed save returns a fresh object; never clobber text typed after that save started.
  useEffect(() => {
    const awaiting = awaitingPublicationRef.current
    const currentText = formatGitHostWebSchemesText(schemes)
    if (awaiting && awaiting.seq === saveSeqRef.current && currentText === awaiting.text) {
      awaitingPublicationRef.current = null
      setSaveFailed(false)
      if (draftRef.current === awaiting.text) {
        dirtyRef.current = false
      }
    }
    if (!dirtyRef.current) {
      draftRef.current = currentText
      setDraft(currentText)
    }
  }, [schemes])

  const persistedText = formatGitHostWebSchemesText(schemes)

  const save = (submitted: string, force = false): void => {
    if (!settingsLoaded) {
      return
    }
    const next = parseGitHostWebSchemesText(submitted)
    const seq = ++saveSeqRef.current
    awaitingPublicationRef.current = null
    // Focus and blur without edits must not write; a pending save means persistedText is stale.
    if (
      !force &&
      pendingSavesRef.current === 0 &&
      formatGitHostWebSchemesText(next) === persistedText
    ) {
      dirtyRef.current = false
      setSaveFailed(false)
      draftRef.current = persistedText
      setDraft(persistedText)
      return
    }
    dirtyRef.current = true
    setSaveFailed(false)
    pendingSavesRef.current += 1
    void appStoreActions
      .updateSettingsOrThrow({ gitHostWebSchemes: next })
      .then(() => {
        pendingSavesRef.current -= 1
        // Only the newest save may reconcile; any edit since submit (even an unfinished line) stays dirty.
        const savedText = formatGitHostWebSchemesText(next)
        if (saveSeqRef.current === seq && draftRef.current === submitted) {
          const currentText = formatGitHostWebSchemesText(
            useAppStore.getState().settings?.gitHostWebSchemes
          )
          if (currentText !== savedText) {
            awaitingPublicationRef.current = { seq, text: savedText }
            return
          }
          dirtyRef.current = false
          setDraft(savedText)
          draftRef.current = savedText
        }
      })
      .catch(() => {
        pendingSavesRef.current -= 1
        if (saveSeqRef.current === seq) {
          setSaveFailed(true)
        }
      })
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor="git-host-web-schemes" variant="settings">
        {t(
          'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_label',
          'Self-hosted web URL schemes'
        )}
      </Label>
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_help',
          'When git remotes use SSH but the forge web UI is HTTP-only, list one host per line as host=http (or host=https). The project remote link uses this scheme.'
        )}
      </p>
      <textarea
        id="git-host-web-schemes"
        value={draft}
        rows={3}
        spellCheck={false}
        disabled={!settingsLoaded}
        className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
        placeholder={t(
          'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_placeholder',
          'gitlab.company.test=http'
        )}
        onChange={(event) => {
          dirtyRef.current = true
          setSaveFailed(false)
          draftRef.current = event.target.value
          setDraft(event.target.value)
        }}
        onFocus={() => {
          if (draft === persistedText) {
            dirtyRef.current = false
          }
        }}
        onBlur={() => save(draft)}
      />
      {saveFailed ? (
        <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
          <span>
            {t(
              'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_save_failed',
              'Could not save the web URL schemes.'
            )}
          </span>
          <Button variant="ghost" size="sm" onClick={() => save(draft, true)}>
            {t(
              'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_retry',
              'Retry'
            )}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
