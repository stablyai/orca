import type React from 'react'
import { FolderTree, RotateCcw } from 'lucide-react'
import type { RepoIcon } from '#shared/repository/appearance/repo-icon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { RepositoryIconTabs } from '@/components/settings/repository/identity/RepositoryIconTabs'
import { useTranslate } from '@/i18n/use-translate'

function initialTabFor(icon: RepoIcon | null): 'avatar' | 'icon' | 'emoji' {
  if (icon?.type === 'image') {
    return 'avatar'
  }
  return icon?.type === 'emoji' ? 'emoji' : 'icon'
}

export function ProjectGroupIconDialog({
  open,
  groupName,
  icon,
  onOpenChange,
  onSetIcon
}: {
  open: boolean
  groupName: string
  icon: RepoIcon | null
  onOpenChange: (open: boolean) => void
  onSetIcon: (icon: RepoIcon | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.ProjectGroupIconDialog.title', 'Group Icon')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.ProjectGroupIconDialog.description',
              'Choose the icon shown next to this group in the sidebar.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted/30 text-foreground">
            {icon ? (
              <RepoIconGlyph
                repoIcon={icon}
                className="size-6 text-xl"
                iconClassName="size-5"
                fallback={<FolderTree className="size-5" />}
              />
            ) : (
              <FolderTree className="size-5" />
            )}
          </span>
          <div className="min-w-0 flex-1 truncate text-sm font-semibold">{groupName}</div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-2"
            disabled={!icon}
            onClick={() => onSetIcon(null)}
          >
            <RotateCcw className="size-3.5" />
            {t('auto.components.settings.RepositoryIconPicker.549d126081', 'Reset')}
          </Button>
        </div>
        <RepositoryIconTabs
          initialTab={initialTabFor(icon)}
          selectedLucideName={icon?.type === 'lucide' ? icon.name : null}
          selectedEmoji={icon?.type === 'emoji' ? icon.emoji : ''}
          onSetIcon={onSetIcon}
        />
        <DialogFooter>
          <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
            {t('auto.components.sidebar.ProjectGroupIconDialog.done', 'Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
