import { GalleryHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import type { Repo } from '#shared/repository/repo-types'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import { moveReposToSpace } from './move-repos-to-space'
import { openSpaceDialog } from './space-dialog-state'
import {
  DEFAULT_SPACE_ID,
  hasSpaces,
  removeSpace,
  spaceIdOfProject
} from '@/lib/spaces/space-layout'
import { spaceName } from './space-name'
import { saveSpaces, useSpaces } from '@/lib/spaces/space-storage'
import { SpaceGlyph } from './SpaceGlyph'

export function MoveToSpaceMenu({
  repos,
  label
}: {
  repos: readonly [Repo, ...Repo[]]
  label?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const { layout } = useSpaces()
  if (!isMainWindow()) {
    return null
  }
  const spaceId = spaceIdOfProject(layout, repos[0].id)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <GalleryHorizontal className="size-3.5" />
        {label ?? t('sidebar.spaces.moveTo', 'Move to Space')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable>
        {hasSpaces(layout) ? (
          <>
            <DropdownMenuRadioGroup
              value={spaceId}
              onValueChange={(id) => id !== spaceId && moveReposToSpace(repos, id)}
            >
              {layout.spaces.map((space) => (
                <DropdownMenuRadioItem key={space.id} value={space.id}>
                  <SpaceGlyph emoji={space.emoji} className="text-muted-foreground" />
                  {spaceName(space, t)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem onSelect={() => openSpaceDialog({ kind: 'new', repos })}>
          <Plus className="size-3.5" />
          {t('sidebar.spaces.newEllipsis', 'New Space…')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** For the sidebar options: a new Space, and changes to the one on screen. */
export function SpaceMenuItems(): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { layout, active } = useSpaces()
  if (!isMainWindow()) {
    return null
  }
  const deleteActive = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('sidebar.spaces.deleteTitle', 'Delete {{name}}?', { name: spaceName(active, t) }),
      description: t(
        'sidebar.spaces.deleteDescription',
        'Its projects move to {{space}}. Nothing is removed from disk.',
        { space: spaceName(layout.spaces[0], t) }
      ),
      confirmLabel: t('sidebar.spaces.delete', 'Delete Space'),
      confirmVariant: 'destructive'
    })
    if (confirmed && saveSpaces((current) => removeSpace(current, active.id))) {
      // It names projects of the deleted Space.
      appStoreActions.setFilterRepoIds([])
    }
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => openSpaceDialog({ kind: 'new', repos: [] })}>
        <Plus />
        {t('sidebar.spaces.newEllipsis', 'New Space…')}
      </DropdownMenuItem>
      {hasSpaces(layout) ? (
        <DropdownMenuItem onSelect={() => openSpaceDialog({ kind: 'edit', space: active })}>
          <Pencil />
          {t('sidebar.spaces.editEllipsis', 'Edit Space…')}
        </DropdownMenuItem>
      ) : null}
      {active.id === DEFAULT_SPACE_ID ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void deleteActive()}>
            <Trash2 />
            {t('sidebar.spaces.delete', 'Delete Space')}
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}
