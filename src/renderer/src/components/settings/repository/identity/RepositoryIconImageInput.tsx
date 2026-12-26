import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ImageUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import type { RepoIcon } from '../../../../../../shared/repository/appearance/repo-icon'
import { REPOSITORY_ICON_IMAGE_TYPES, repositoryIconFromImage } from './repository-icon-image'

export function RepositoryIconImageInput({
  disabled = false,
  iconRevision = '',
  choiceRevision,
  onBusyChange,
  onImage
}: {
  disabled?: boolean
  /** Changes when the project's icon was changed by a choice other than this input. */
  iconRevision?: string
  /** External picks advance synchronously, before iconRevision reflects the saved value. */
  choiceRevision?: React.RefObject<number>
  onBusyChange?: (busy: boolean) => void
  onImage: (icon: RepoIcon) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const mounted = useMountedRef()
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  const onBusyChangeRef = useRef(onBusyChange)
  useEffect(() => {
    onBusyChangeRef.current = onBusyChange
  })
  const reportBusy = (value: boolean): void => {
    onBusyChangeRef.current?.(value)
  }
  useEffect(
    () => () => {
      if (busyRef.current) {
        onBusyChangeRef.current?.(false)
      }
    },
    []
  )

  // A changed icon means a newer choice (Reset, emoji, ...) won; drop the pending image.
  const pendingRef = useRef(0)
  const revisionRef = useRef(iconRevision)
  useEffect(() => {
    if (revisionRef.current !== iconRevision) {
      revisionRef.current = iconRevision
      pendingRef.current = 0
    }
  }, [iconRevision])

  const take = (file: File): void => {
    if (disabled || busyRef.current) {
      return
    }
    const pending = ++pendingRef.current
    const choice = choiceRevision?.current
    const isCurrent = (): boolean =>
      mounted.current && pendingRef.current === pending && choiceRevision?.current === choice
    busyRef.current = true
    setBusy(true)
    reportBusy(true)
    setError(false)
    void repositoryIconFromImage(file)
      .then(async (icon) => {
        if (isCurrent()) {
          const saved = await onImage(icon)
          if (isCurrent() && !saved) {
            setError(true)
          }
        }
      })
      .catch(() => {
        if (isCurrent()) {
          setError(true)
        }
      })
      .finally(() => {
        if (pendingRef.current === pending) {
          pendingRef.current = 0
        }
        busyRef.current = false
        if (mounted.current) {
          setBusy(false)
          reportBusy(false)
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
        size="lg"
        className="w-full justify-start"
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
