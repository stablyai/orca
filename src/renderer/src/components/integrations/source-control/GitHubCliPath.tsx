import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export function GitHubCliPath({
  path,
  checking,
  connected,
  refresh
}: {
  path: string | null
  checking: boolean
  connected: boolean
  refresh: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const changePath = window.api.preflight.changeGhPath
  if (!changePath) {
    return null
  }

  async function change(action: 'choose' | 'reset'): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const result = await changePath?.(action)
      if (result === 'invalid') {
        setError(
          t('settings.integrations.ghPath.invalid', 'Choose a working GitHub CLI executable (gh).')
        )
      } else if (result === 'changed') {
        // An older in-flight check may still be using the previous executable.
        appStoreActions.invalidatePreflightStatus()
        refresh()
      }
    } catch {
      setError(
        t('settings.integrations.ghPath.failed', 'Could not change the GitHub CLI path. Try again.')
      )
    }
    setBusy(false)
  }

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        {path ? (
          <code className="w-full break-all select-text text-xs text-muted-foreground">{path}</code>
        ) : (
          <span className="flex-1 basis-40 text-xs text-muted-foreground">
            {t('settings.integrations.ghPath.automatic', 'GitHub CLI path: Automatic')}
          </span>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy || checking}
          onClick={() => void change('choose')}
        >
          {t('settings.integrations.ghPath.choose', 'Choose gh…')}
        </Button>
        {path && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || checking}
            onClick={() => void change('reset')}
          >
            {t('settings.integrations.ghPath.reset', 'Use automatic detection')}
          </Button>
        )}
        {path && connected && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={refresh}>
            {t(
              'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
              'Re-check'
            )}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
