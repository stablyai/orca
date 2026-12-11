import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatGitHostWebSchemesText,
  parseGitHostWebSchemesText
} from './git-host-web-schemes-text'

export function GitHostWebSchemesField(): React.JSX.Element {
  const t = useTranslate()
  const settingsLoaded = useAppStore((s) => s.settings !== null)
  const schemes = useAppStore((s) => s.settings?.gitHostWebSchemes)
  const updateSettingsOrThrow = useAppStore((s) => s.updateSettingsOrThrow)
  const [draft, setDraft] = useState(() => formatGitHostWebSchemesText(schemes))
  const [saveFailed, setSaveFailed] = useState(false)
  const dirtyRef = useRef(false)
  const editGenerationRef = useRef(0)

  // A completed save returns a fresh object; never clobber text typed after that save started.
  useEffect(() => {
    if (!dirtyRef.current) {
      setDraft(formatGitHostWebSchemesText(schemes))
    }
  }, [schemes])

  const persistedText = formatGitHostWebSchemesText(schemes)

  const save = (submitted: string): void => {
    if (!settingsLoaded) {
      return
    }
    const next = parseGitHostWebSchemesText(submitted)
    const generation = editGenerationRef.current
    // Focus and blur without edits must not write; normalization-only edits just adopt the text.
    if (formatGitHostWebSchemesText(next) === persistedText) {
      dirtyRef.current = false
      setSaveFailed(false)
      setDraft(persistedText)
      return
    }
    dirtyRef.current = true
    void updateSettingsOrThrow({ gitHostWebSchemes: next })
      .then(() => {
        setSaveFailed(false)
        // Normalization can rewrite the text; adopt it unless the user kept typing.
        if (editGenerationRef.current === generation) {
          dirtyRef.current = false
          setDraft(formatGitHostWebSchemesText(next))
        }
      })
      .catch(() => {
        setSaveFailed(true)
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
          editGenerationRef.current += 1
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
          <Button variant="ghost" size="sm" onClick={() => save(draft)}>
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
