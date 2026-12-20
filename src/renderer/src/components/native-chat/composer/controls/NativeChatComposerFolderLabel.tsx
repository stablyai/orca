import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

type Props = {
  folderWorkspaceId: string
  hostId: ExecutionHostId
  name: string
  path?: string
  className: string
  textClassName: string
  onCopyError: () => void
}

export function NativeChatComposerFolderLabel(props: Props): React.JSX.Element {
  // Keying by host+folder resets open, draft, error, and in-flight guards on workspace switches.
  return <FolderLabelPopover key={`${props.hostId}::${props.folderWorkspaceId}`} {...props} />
}

function FolderLabelPopover({ className, ...rest }: Props): React.JSX.Element {
  const { folderWorkspaceId, hostId, name, path, textClassName, onCopyError } = rest
  const t = useTranslate()
  const inputId = useId()
  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [draft, setDraft] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const nameCopy = useClipboardTextCopyFeedback(name, { onCopyError })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const trimmed = draft.trim()
  const canSave = !saving && trimmed.length > 0 && trimmed !== name
  const copied = nameCopy.status === 'copied'
  const copiedLabel = t('components.native-chat.copyMessage.copied', 'Copied')
  const copyLabel = copied
    ? copiedLabel
    : t('components.native-chat.composerWorkspace.copyFolderName', 'Copy name')
  const pathHint = t(
    'components.native-chat.composerWorkspace.renameFolderPathHint',
    'Only changes the display name; the folder path stays the same.'
  )
  const close = () => handleOpenChange(false)
  const copyName = () => void nameCopy.copyText()
  const renameAria = t(
    'components.native-chat.composerWorkspace.renameFolderAria',
    'Rename folder {{value0}}',
    { value0: name }
  )
  const renameFailed = t(
    'components.native-chat.composerWorkspace.renameFolderFailed',
    'Could not rename folder'
  )

  const handleOpenChange = (nextOpen: boolean): void => {
    if (savingRef.current && !nextOpen) {
      return
    }
    setOpen(nextOpen)
    setTooltipOpen(false)
    if (nextOpen) {
      setDraft(name)
      setError(null)
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (savingRef.current || !canSave) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(null)
    let updated = false
    try {
      updated = await useAppStore
        .getState()
        .updateFolderWorkspace(folderWorkspaceId, { name: trimmed }, { executionHostId: hostId })
    } catch {
      updated = false
    } finally {
      savingRef.current = false
    }
    if (!mountedRef.current) {
      return
    }
    setSaving(false)
    if (updated) {
      setOpen(false)
      setError(null)
    } else {
      setError(renameFailed)
    }
  }

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <Tooltip open={open ? false : tooltipOpen} onOpenChange={setTooltipOpen}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className={className}
                aria-label={renameAria}
              >
                <Folder className="size-3" aria-hidden />
                <span className={textClassName}>{name}</span>
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {path ?? name}
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={4}
          className="w-64"
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            inputRef.current?.focus()
            inputRef.current?.select()
          }}
        >
          <form
            onSubmit={(event) => void handleSubmit(event)}
            className="flex flex-col gap-2 p-2.5"
          >
            <label htmlFor={inputId} className="text-xs font-medium text-foreground">
              {t('components.native-chat.composerWorkspace.folderNameLabel', 'Folder name')}
            </label>
            <Input
              id={inputId}
              ref={inputRef}
              density="compact"
              value={draft}
              maxLength={120}
              disabled={saving}
              onChange={(event) => {
                setDraft(event.target.value)
                setError(null)
              }}
            />
            {path && (
              <p className="truncate font-mono text-2xs text-muted-foreground" title={path}>
                {path}
              </p>
            )}
            <p className="text-2xs text-muted-foreground">{pathHint}</p>
            {error && (
              <p role="alert" className="text-2xs text-destructive">
                {error}
              </p>
            )}
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <Button type="button" variant="ghost" size="xs" disabled={saving} onClick={copyName}>
                {copied ? (
                  <Check className="size-3 text-status-success" aria-hidden />
                ) : (
                  <Copy className="size-3" aria-hidden />
                )}
                <span>{copyLabel}</span>
              </Button>
              <div className="flex items-center gap-1.5">
                <Button type="button" variant="ghost" size="xs" disabled={saving} onClick={close}>
                  {t('components.native-chat.composerWorkspace.cancelRenameFolder', 'Cancel')}
                </Button>
                <Button type="submit" size="xs" disabled={!canSave}>
                  {t('components.native-chat.composerWorkspace.saveRenameFolder', 'Save')}
                </Button>
              </div>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      <span role="status" className="sr-only">
        {copied && copiedLabel}
      </span>
    </>
  )
}
