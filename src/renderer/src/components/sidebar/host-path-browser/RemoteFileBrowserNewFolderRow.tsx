import type React from 'react'
import { useEffect, useEffectEvent, useId, useRef, useState, type RefObject } from 'react'
import { Check, Folder, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { createRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

export function RemoteFileBrowserNewFolderRow({
  environmentId,
  parentPath,
  genRef,
  forgetListings,
  navigate,
  refresh,
  onClose
}: {
  environmentId: string
  parentPath: string
  /** The browser's navigation generation; it also moves when the browser unmounts. */
  genRef: RefObject<number>
  forgetListings: () => void
  navigate: (dirPath: string) => void
  refresh: () => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const errorId = useId()
  const rowRef = useRef<HTMLDivElement>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const closeFromEscape = useEffectEvent(onClose)

  useEffect(() => {
    // Dialogs act on Escape in document capture, before any React handler here could stop it.
    const handleEscape = (event: KeyboardEvent): void => {
      if (
        event.key !== 'Escape' ||
        !(event.target instanceof Node) ||
        !rowRef.current?.contains(event.target)
      ) {
        return
      }
      event.stopPropagation()
      // The IME's own Escape only drops its candidate.
      if (!isImeOwnedKeyboardEvent(event)) {
        event.preventDefault()
        closeFromEscape()
      }
    }
    window.addEventListener('keydown', handleEscape, { capture: true })
    return () => window.removeEventListener('keydown', handleEscape, { capture: true })
  }, [])

  const submit = async (): Promise<void> => {
    if (creating) {
      return
    }
    const gen = genRef.current
    setCreating(true)
    setError(null)
    try {
      // Stray spaces around a typed name are a slip, and Windows can't open a name ending in one.
      const { createdPath } = await createRuntimeServerDirectory(
        environmentId,
        parentPath,
        name.trim()
      )
      forgetListings()
      if (gen !== genRef.current) {
        return
      }
      if (rowRef.current) {
        onClose()
        navigate(createdPath)
      } else {
        // Closed while the host was still creating the folder it now has.
        void refresh()
      }
    } catch (err) {
      // A lost reply may still have made the folder, and "already exists" means the listing is old.
      forgetListings()
      if (gen === genRef.current) {
        void refresh()
      }
      setCreating(false)
      setError(
        isMethodMissing(err, HOSTS_BEFORE.v1_4_330)
          ? t(
              'auto.components.sidebar.RemoteFileBrowser.newFolderHostTooOld',
              'Update Orca on this server to create folders from here'
            )
          : (readIpcErrorDetail(err) ?? String(err))
      )
    }
  }

  const nameLabel = t('auto.components.sidebar.RemoteFileBrowser.newFolderName', 'Folder name')
  return (
    <div ref={rowRef} className="shrink-0 border-b border-border px-3 py-1">
      <div className="flex items-center gap-2">
        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
        <ImeInput
          type="text"
          autoFocus
          value={name}
          maxLength={255}
          // Not `disabled`: that drops focus, and Escape would then close the whole dialog.
          readOnly={creating}
          aria-label={nameLabel}
          placeholder={nameLabel}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : errorId}
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void submit()
            }
          }}
          className="h-6 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs read-only:opacity-50 focus:outline-none focus:ring-1 focus:ring-ring aria-invalid:border-destructive/60 aria-invalid:focus:ring-destructive/60"
        />
        <RowIconButton
          label={t('auto.components.sidebar.RemoteFileBrowser.createFolder', 'Create folder')}
          busy={creating}
          onClick={() => void submit()}
        >
          {creating ? <LoadingSpinner className="size-3.5" /> : <Check className="size-3.5" />}
        </RowIconButton>
        <RowIconButton
          label={t(
            'auto.components.sidebar.RemoteFileBrowser.cancelNewFolder',
            'Cancel new folder'
          )}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </RowIconButton>
      </div>
      {error !== null && (
        <p
          id={errorId}
          role="alert"
          className="pt-1 pl-5.5 text-2xs text-destructive [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      )}
    </div>
  )
}

function RowIconButton({
  label,
  busy,
  onClick,
  children
}: {
  label: string
  busy?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-xs"
          variant="ghost-inset"
          aria-disabled={busy}
          aria-label={label}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
