import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

type Inventory = Awaited<ReturnType<NonNullable<typeof window.api.preflight.portableBackends>>>

function BackendVersion({ index }: { index: number }): React.JSX.Element {
  const t = useTranslate()
  const [loading, setLoading] = useState(false)
  const [version, setVersion] = useState<string | null | undefined>()
  const check = async (): Promise<void> => {
    setLoading(true)
    try {
      setVersion((await window.api.preflight.portableBackendVersion?.(index)) ?? null)
    } catch {
      setVersion(null)
    }
    setLoading(false)
  }
  return (
    <Button variant="outline" size="sm" disabled={loading} onClick={() => void check()}>
      {loading
        ? t('portableBackends.checking', 'Checking…')
        : version === null
          ? t('portableBackends.retry', 'Retry version check')
          : (version ?? t('portableBackends.version', 'Check version'))}
    </Button>
  )
}

export function PortableBackends(): React.JSX.Element | null {
  const t = useTranslate()
  const [inventory, setInventory] = useState<Inventory>(null)
  const [openError, setOpenError] = useState(false)
  useEffect(() => {
    let active = true
    void window.api.preflight
      .portableBackends?.()
      .then((value) => {
        if (active) {
          setInventory(value)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  if (!inventory) {
    return null
  }
  return (
    <section className="space-y-2 border-b border-border py-3 text-sm">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{t('portableBackends.title', 'Portable backends')}</h3>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setOpenError(false)
            void window.api.shell.openInFileManager(inventory.folder, LOCAL_EXECUTION_HOST_ID).then(
              (result) => setOpenError(!result.ok),
              () => setOpenError(true)
            )
          }}
        >
          {t('portableBackends.open', 'Open folder')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'portableBackends.help',
          'Put trusted CLIs in their own subfolders or list their folders in paths.txt. Restart Orca to rescan. Set commands and environment variables per agent below.'
        )}
      </p>
      <p className="select-text break-all font-mono text-xs text-muted-foreground">
        {inventory.folder}
      </p>
      {openError && (
        <p className="text-xs text-destructive">
          {t('portableBackends.openError', 'Could not open the folder. Check that it exists.')}
        </p>
      )}
      {inventory.skipped > 0 && (
        <p className="text-xs text-muted-foreground">
          {t(
            'portableBackends.skipped',
            'Some folders could not be used. Check their paths and CLI filenames.'
          )}
        </p>
      )}
      {inventory.files.map((file, index) => (
        <div className="flex items-center justify-between gap-3" key={file}>
          <span title={file} className="select-text break-all font-mono text-xs">
            {file.startsWith(`${inventory.folder}\\`)
              ? file.slice(inventory.folder.length + 1)
              : file}
          </span>
          <BackendVersion index={index} />
        </div>
      ))}
    </section>
  )
}
