import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { CustomBrowser } from '../../../../../../shared/browser/navigation/custom-browser'

export function CustomBrowsersSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const [browsers, setBrowsers] = useState<CustomBrowser[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [executable, setExecutable] = useState('')
  const [args, setArgs] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!window.api.shell.listCustomBrowsers) {
      return
    }
    void window.api.shell
      .listCustomBrowsers()
      .then((value) => {
        setBrowsers(value)
        setLoaded(true)
      })
      .catch((error: unknown) => setError(String(error)))
  }, [])
  if (!window.api.shell.saveCustomBrowsers) {
    return null
  }
  const clear = (): void => {
    setEditing(null)
    setName('')
    setExecutable('')
    setArgs('')
  }
  const save = async (next: CustomBrowser[]): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const saved = await window.api.shell.saveCustomBrowsers!(next)
      setBrowsers(saved)
      clear()
    } catch (error) {
      setError(String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3 py-2">
      <Label>{t('browser.custom.title', 'Custom browsers')}</Label>
      <p className="text-muted-foreground text-sm">
        {t(
          'browser.custom.description',
          'Add browsers for Open in… on links. Configuration and launches stay on this device. System Browser and Orca Browser remain available.'
        )}
      </p>
      {browsers.map((browser) => (
        <div key={browser.id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{browser.name}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setEditing(browser.id)
              setName(browser.name)
              setExecutable(browser.executable)
              setArgs(browser.args.join('\n'))
            }}
          >
            {t('browser.custom.edit', 'Edit')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void save(browsers.filter((entry) => entry.id !== browser.id))}
          >
            {t('browser.custom.remove', 'Remove')}
          </Button>
        </div>
      ))}
      <div className="space-y-2">
        <Label htmlFor="custom-browser-name">{t('browser.custom.name', 'Name')}</Label>
        <Input
          id="custom-browser-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Label htmlFor="custom-browser-executable">
          {t('browser.custom.executable', 'Executable path')}
        </Label>
        <Input
          id="custom-browser-executable"
          value={executable}
          onChange={(event) => setExecutable(event.target.value)}
        />
        <p className="text-muted-foreground text-sm">
          {t(
            'browser.custom.pathHelp',
            'Use the full path to a local executable, not a command or app folder.'
          )}
        </p>
        <Label htmlFor="custom-browser-args">
          {t('browser.custom.args', 'Arguments (optional)')}
        </Label>
        <Textarea
          id="custom-browser-args"
          value={args}
          onChange={(event) => setArgs(event.target.value)}
        />
        <p className="text-muted-foreground text-sm">
          {t(
            'browser.custom.argsHelp',
            'One argument per line, without shell quotes. For example: --profile-directory=Work. The link URL is appended as the final argument.'
          )}
        </p>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button
            disabled={busy || !loaded || !name.trim() || !executable.trim()}
            onClick={() => {
              const browser = {
                id: editing ?? createNonSecureContextUuid(),
                name,
                executable,
                args: args ? args.split('\n') : []
              }
              void save(
                editing
                  ? browsers.map((entry) => (entry.id === editing ? browser : entry))
                  : [...browsers, browser]
              )
            }}
          >
            {editing
              ? t('browser.custom.save', 'Save browser')
              : t('browser.custom.add', 'Add browser')}
          </Button>
          {editing ? (
            <Button variant="ghost" disabled={busy} onClick={clear}>
              {t('browser.custom.cancel', 'Cancel')}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  )
}
