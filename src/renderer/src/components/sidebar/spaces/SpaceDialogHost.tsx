import { Suspense, useId, useState } from 'react'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { moveReposToSpace } from './move-repos-to-space'
import { openSpaceDialog, useSpaceDialog, type SpaceDialogAction } from './space-dialog-state'
import { MAX_SPACE_NAME_LENGTH, putSpace, type SpaceLayout } from '@/lib/spaces/space-layout'
import { spaceName } from './space-name'
import { saveSpaces } from '@/lib/spaces/space-storage'
import { showSpace } from './space-switching'
import { SpaceGlyph } from './SpaceGlyph'

const EmojiPicker = lazyWithRetry(
  () =>
    import('../../settings/repository/identity/RepositoryIconEmojiPicker').then((module) => ({
      default: module.RepositoryIconEmojiPicker
    })),
  { reloadKey: 'repo-icon-emoji-picker' }
)

const close = (): void => openSpaceDialog(null)

function SpaceForm({ action, open }: { action: SpaceDialogAction; open: boolean }) {
  const t = useTranslate()
  const space = action.kind === 'edit' ? action.space : null
  const savedName = space ? spaceName(space, t) : ''
  const [name, setName] = useState(savedName)
  const [emoji, setEmoji] = useState(space?.emoji)
  const inputId = useId()
  const [attempted, setAttempted] = useSubmitAttempt()
  const nameError = useFieldError(attempted && !name.trim())
  const submit = (): void => {
    setAttempted(true)
    // A second click lands here while the dialog closes and would add the Space twice.
    if (!open || !name.trim()) {
      return
    }
    const id = space?.id ?? createNonSecureContextUuid()
    // The default name stays unsaved until it is changed, so it follows the language.
    const edited = { id, name: space && name === savedName ? space.name : name, emoji }
    // Another browser tab can delete the Space while this dialog is open.
    const isGone = (layout: SpaceLayout): boolean =>
      space !== null && !layout.spaces.some((other) => other.id === id)
    const put = (layout: SpaceLayout): SpaceLayout =>
      isGone(layout) ? layout : putSpace(layout, edited)
    const moved = action.kind === 'new' ? action.repos : []
    if (!(moved.length > 0 ? moveReposToSpace(moved, id, put) : saveSpaces(put))) {
      return
    }
    close()
    // Moving one project out should not take the user away from the rest.
    if (action.kind === 'new' && moved.length === 0) {
      showSpace(id)
    }
  }
  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {space ? t('sidebar.spaces.edit', 'Edit Space') : t('sidebar.spaces.new', 'New Space')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'sidebar.spaces.description',
            'The sidebar shows the projects of one Space at a time.'
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-1">
        <Label htmlFor={inputId}>{t('sidebar.spaces.name', 'Space name')}</Label>
        <div className="flex items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
            <SpaceGlyph emoji={emoji} />
          </span>
          <Input
            autoFocus
            id={inputId}
            {...nameError.props}
            value={name}
            maxLength={MAX_SPACE_NAME_LENGTH}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {nameError.hint}
      </div>
      <div
        className="-mr-5 h-[248px]"
        onKeyDown={(event) => {
          // Enter in the emoji search picks nothing, and must not submit the form around it.
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            event.preventDefault()
          }
        }}
      >
        <Suspense fallback={null}>
          <EmojiPicker
            compact
            roomyHeight={248}
            selectedEmoji={emoji ?? ''}
            onSetIcon={(icon) => {
              if (icon?.type === 'emoji') {
                // Picking the chosen one again goes back to a dot.
                setEmoji(icon.emoji === emoji ? undefined : icon.emoji)
              }
            }}
          />
        </Suspense>
      </div>
      <DialogFooter>
        <Button variant="ghost" type="button" onClick={close}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button type="submit">
          {space ? t('common.save', 'Save') : t('sidebar.spaces.create', 'Create Space')}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function SpaceDialogHost(): React.JSX.Element | null {
  const action = useSpaceDialog()
  // Kept through the closing animation, which would otherwise play on an empty dialog.
  const [shown, setShown] = useState(action)
  if (action && action !== shown) {
    setShown(action)
  }
  return shown ? (
    <Dialog open={action !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent size="confirm" scrollable>
        <SpaceForm action={shown} open={action !== null} />
      </DialogContent>
    </Dialog>
  ) : null
}
