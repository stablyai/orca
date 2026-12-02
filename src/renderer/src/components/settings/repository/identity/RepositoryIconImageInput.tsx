import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ImageUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import type { RepoIcon } from '../../../../../../shared/repository/appearance/repo-icon'
import { REPOSITORY_ICON_IMAGE_TYPES, repositoryIconFromImage } from './repository-icon-image'

export function RepositoryIconImageInput({
  disabled = false,
  onImage
}: {
  disabled?: boolean
  onImage: (icon: RepoIcon) => void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const mounted = useMountedRef()
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  const take = (file: File): void => {
    if (disabled || busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(false)
    void repositoryIconFromImage(file)
      .then((icon) => (mounted.current ? onImage(icon) : undefined))
      .then((saved) => {
        if (mounted.current && saved === false) {
          setError(true)
        }
      })
      .catch(() => {
        if (mounted.current) {
          setError(true)
        }
      })
      .finally(() => {
        busyRef.current = false
        if (mounted.current) {
          setBusy(false)
        }
      })
  }
  const takePastedImage = useEffectEvent(take)

  useEffect(() => {
    const host = rootRef.current?.closest('[data-project-icon-paste]')
    if (!host || disabled) {
      return
    }
    const onPaste = (event: Event): void => {
      if (!(event instanceof ClipboardEvent) || event.defaultPrevented) {
        return
      }
      const file = Array.from(event.clipboardData?.files ?? []).find((entry) =>
        entry.type.startsWith('image/')
      )
      if (file) {
        event.preventDefault()
        takePastedImage(file)
      }
    }
    host.addEventListener('paste', onPaste)
    return () => host.removeEventListener('paste', onPaste)
  }, [disabled])

  return (
    <div ref={rootRef} className="space-y-1.5">
      <input
        ref={inputRef}
        type="file"
        accept={REPOSITORY_ICON_IMAGE_TYPES.join(',')}
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) {
            take(file)
          }
        }}
      />
      <Button
        type="button"
        variant="outline"
        disabled={disabled || busy}
        className="h-auto min-h-12 w-full justify-start gap-2.5 border-dashed py-2"
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            event.dataTransfer.dropEffect = disabled || busy ? 'none' : 'copy'
          }
        }}
        onDrop={(event) => {
          const file = event.dataTransfer.files[0]
          if (file) {
            event.preventDefault()
            take(file)
          }
        }}
      >
        <ImageUp className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 whitespace-normal text-left">
          <span className="block">
            {t('settings.repository.customIcon.choose', 'Upload, paste or drop an image')}
          </span>
          <span className="block text-xs font-normal text-muted-foreground">
            {t('settings.repository.customIcon.formats', 'PNG, JPG, WebP or GIF')}
          </span>
        </span>
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'settings.repository.customIcon.failed',
            'Couldn’t set the project icon. Try a smaller PNG, JPG, WebP or GIF.'
          )}
        </p>
      ) : null}
    </div>
  )
}
