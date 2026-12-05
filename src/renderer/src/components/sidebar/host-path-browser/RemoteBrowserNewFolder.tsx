import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export function RemoteBrowserNewFolder({
  parent,
  environmentId,
  onCreated
}: {
  parent: string
  environmentId: string
  onCreated: (path: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const label = t('auto.components.sidebar.RemoteFileBrowser.newFolder', 'New folder')

  async function create(): Promise<void> {
    if (!name?.trim() || pending) {
      return
    }
    setPending(true)
    setError('')
    try {
      const path = await callRuntimeRpc<string>(
        { kind: 'environment', environmentId },
        'files.createServerDirectory',
        { parent, name: name.trim() }
      )
      if (input.current) {
        onCreated(path)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPending(false)
    }
  }

  return name === null ? (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="self-start"
      onClick={() => setName('')}
    >
      {label}
    </Button>
  ) : (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Input
          ref={input}
          autoFocus
          aria-label={label}
          placeholder={label}
          value={name}
          disabled={pending}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              void create()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setName(null)
              setError('')
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          disabled={pending || !name.trim()}
          onClick={() => void create()}
        >
          {t('auto.components.sidebar.RemoteFileBrowser.createFolder', 'Create folder')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setName(null)
            setError('')
          }}
        >
          {t('auto.components.sidebar.RemoteFileBrowser.f8b1deb1a4', 'Cancel')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
