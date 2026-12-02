import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'

function normalizeGiteaServerInput(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password
    ) {
      return null
    }
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${pathname}`
  } catch {
    return null
  }
}

async function persistGiteaApiBaseUrl(
  updateSettings: (updates: { giteaApiBaseUrl: string | null }) => Promise<void> | void,
  nextUrl: string | null,
  onDone: () => void
): Promise<void> {
  try {
    await updateSettings({ giteaApiBaseUrl: nextUrl })
  } finally {
    onDone()
  }
}

export function GiteaServerUrlForm({ onSaved }: { onSaved: () => void }): React.JSX.Element {
  const t = useTranslate()
  const savedUrl = useAppStore((s) => s.settings?.giteaApiBaseUrl ?? '')
  const updateSettings = useAppStore((s) => s.updateSettings)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const value = draft ?? savedUrl

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = value.trim()
    const nextUrl = trimmed ? normalizeGiteaServerInput(trimmed) : null
    if (trimmed && !nextUrl) {
      setError(
        t(
          'settings.integrations.gitea.invalidServerUrl',
          'Enter a valid http:// or https:// Gitea server URL.'
        )
      )
      return
    }
    setError(null)
    setSaving(true)
    await persistGiteaApiBaseUrl(updateSettings, nextUrl, () => {
      setSaving(false)
    })
    setDraft(null)
    onSaved()
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Input
          type="text"
          variant="code"
          value={value}
          onChange={(event) => {
            setDraft(event.target.value)
            if (error) {
              setError(null)
            }
          }}
          placeholder={t(
            'settings.integrations.gitea.serverUrlPlaceholder',
            'https://git.company.com'
          )}
          aria-label={t('settings.integrations.gitea.serverUrlLabel', 'Gitea server URL')}
          className="h-8"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={saving}>
          {t('settings.integrations.gitea.saveServerUrl', 'Save')}
        </Button>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </form>
  )
}
