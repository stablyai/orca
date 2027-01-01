import React, { useCallback, useId, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { getRelativePathInsideRoot } from '@/lib/path'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { splitUntitledFileName } from './untitled-file-rename-path'

type UntitledFileRenameDialogProps = {
  open: boolean
  currentName: string
  worktreePath: string
  externalError?: string | null
  onClearExternalError?: () => void
  disableBrowse?: boolean
  onClose: () => void
  onConfirm: (newRelativePath: string) => void
}

export function UntitledFileRenameDialog({
  open,
  currentName,
  worktreePath,
  externalError,
  onClearExternalError,
  disableBrowse = false,
  onClose,
  onConfirm
}: UntitledFileRenameDialogProps): React.JSX.Element {
  const t = useTranslate()
  const nameFieldId = useId()
  const folderFieldId = useId()
  const [name, setName] = useState('')
  const [dir, setDir] = useState(worktreePath)
  const [error, setError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const focusFrameRef = useRef<number | null>(null)
  const [seededOpenState, setSeededOpenState] = useState({ open: false, currentName, worktreePath })
  const mountedRef = useMountedRef()

  const displayError = externalError ?? error
  const clearError = useCallback(() => {
    setError(null)
    onClearExternalError?.()
  }, [onClearExternalError])
  const browseLabel = disableBrowse
    ? t(
        'auto.components.editor.UntitledFileRenameDialog.5e7f0d8a80',
        'Folder picker unavailable for remote files'
      )
    : t('auto.components.editor.UntitledFileRenameDialog.725868c75d', 'Browse folders')

  const cancelFocusFrame = useCallback(() => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
  }, [])

  const setNameInputNode = useCallback(
    (node: HTMLInputElement | null): void => {
      if (!node) {
        // Radix may unmount before deferred focus runs; cancel from ref cleanup.
        cancelFocusFrame()
      }
      nameInputRef.current = node
    },
    [cancelFocusFrame]
  )

  // Seed before painting; Radix’s open lifecycle owns focus without a post-render effect.
  if (open) {
    if (
      !seededOpenState.open ||
      seededOpenState.currentName !== currentName ||
      seededOpenState.worktreePath !== worktreePath
    ) {
      setSeededOpenState({ open: true, currentName, worktreePath })
      setName(splitUntitledFileName(currentName).stem)
      setDir(worktreePath)
      setError(null)
    }
  } else if (seededOpenState.open) {
    // Why: the parent clears currentName on close; keep the saved suffix through the fade-out.
    setSeededOpenState({ ...seededOpenState, open: false })
  }
  const { extension, stem: initialStem } = splitUntitledFileName(seededOpenState.currentName)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => open && (name !== initialStem || dir !== seededOpenState.worktreePath)
  )

  const handleBrowse = useCallback(async () => {
    const picked = await window.api.shell.pickDirectory({ defaultPath: dir || worktreePath })
    if (!picked) {
      return
    }
    if (!mountedRef.current) {
      return
    }
    setDir(picked)
    clearError()
  }, [clearError, dir, mountedRef, worktreePath])

  const handleSubmit = useCallback(() => {
    const typedName = name.trim()
    // A retyped extension in any case (`Notes.MD`) is the same extension, not part of the name.
    const stem =
      extension && typedName.slice(-extension.length).toLowerCase() === extension.toLowerCase()
        ? typedName.slice(0, -extension.length)
        : typedName
    if (!stem) {
      setError(
        translate(
          'auto.components.editor.UntitledFileRenameDialog.nameEmpty',
          'Name cannot be empty'
        )
      )
      return
    }
    if (/[/\\]/.test(stem)) {
      setError(
        translate(
          'auto.components.editor.UntitledFileRenameDialog.nameHasSeparators',
          'Name cannot contain path separators'
        )
      )
      return
    }

    const trimmedDir = dir.trim().replace(/[\\/]+$/, '')
    if (!trimmedDir) {
      setError(
        translate(
          'auto.components.editor.UntitledFileRenameDialog.folderEmpty',
          'Folder path cannot be empty'
        )
      )
      return
    }

    const relDir = getRelativePathInsideRoot(trimmedDir, worktreePath)
    if (relDir === null) {
      setError(
        translate(
          'auto.components.editor.UntitledFileRenameDialog.folderOutsideWorkspace',
          'Folder must be inside the current workspace'
        )
      )
      return
    }

    const fileName = `${stem}${extension}`
    const relativePath = relDir ? `${relDir}/${fileName}` : fileName
    onConfirm(relativePath)
  }, [name, dir, extension, worktreePath, onConfirm])

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="max-w-[340px]"
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelFocusFrame()
          focusFrameRef.current = requestAnimationFrame(() => {
            focusFrameRef.current = null
            nameInputRef.current?.focus()
            nameInputRef.current?.select()
          })
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('auto.components.editor.UntitledFileRenameDialog.674b046582', 'Save as')}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t(
              'auto.components.editor.UntitledFileRenameDialog.description',
              'Name your file and pick a folder.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div>
            <label
              htmlFor={nameFieldId}
              className="text-[11px] font-medium text-muted-foreground mb-1 block"
            >
              {t('auto.components.editor.UntitledFileRenameDialog.b6ed807cc6', 'Name')}
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                id={nameFieldId}
                ref={setNameInputNode}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  clearError()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleSubmit()
                  }
                }}
                placeholder={t(
                  'auto.components.editor.UntitledFileRenameDialog.c8ac7868e6',
                  'file name'
                )}
                className="h-8 text-sm"
                aria-invalid={!!displayError}
              />
              {extension && (
                <span className="text-xs text-muted-foreground shrink-0">{extension}</span>
              )}
            </div>
          </div>
          <div>
            <label
              htmlFor={folderFieldId}
              className="text-[11px] font-medium text-muted-foreground mb-1 block"
            >
              {t('auto.components.editor.UntitledFileRenameDialog.30099dca46', 'Folder')}
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                id={folderFieldId}
                value={dir}
                onChange={(e) => {
                  setDir(e.target.value)
                  clearError()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleSubmit()
                  }
                }}
                className="h-8 text-xs"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* A disabled button gets no pointer events or focus, so the span carries the tooltip. */}
                  <span
                    className="inline-flex rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    aria-disabled={disableBrowse ? true : undefined}
                    tabIndex={disableBrowse ? 0 : undefined}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      disabled={disableBrowse}
                      onClick={() => void handleBrowse()}
                      aria-label={browseLabel}
                    >
                      <FolderOpen className="size-3.5" />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {browseLabel}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        </div>
        {displayError && (
          <p className="text-xs text-destructive mt-1 [overflow-wrap:anywhere]">{displayError}</p>
        )}
        <DialogFooter className="mt-1">
          <Button variant="outline" size="sm" onClick={onClose}>
            {t('auto.components.editor.UntitledFileRenameDialog.949711deb4', 'Cancel')}
          </Button>
          <Button size="sm" onClick={handleSubmit}>
            {t('auto.components.editor.UntitledFileRenameDialog.a7dd27b0bc', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
