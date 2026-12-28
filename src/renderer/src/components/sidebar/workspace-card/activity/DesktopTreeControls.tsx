import type { useDesktopTree } from './use-desktop-tree'
import { DesktopMoveDialog } from './DesktopMoveDialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
export function DesktopTreeControls({
  desktop,
  worktreeId
}: {
  desktop: ReturnType<typeof useDesktopTree>
  worktreeId: string
}) {
  const t = useTranslate()
  const desktopTree = desktop.tree
  return (
    <>
      {desktop.hasArchived && desktopTree && (
        <Button
          variant="ghost"
          size="xs"
          className="self-start"
          onClick={() => desktop.setShowArchived(!desktop.showArchived)}
        >
          {desktop.showArchived
            ? t('sidebar.desktopTree.hideOriginals', 'Hide archived originals')
            : t('sidebar.desktopTree.showOriginals', 'Show archived originals')}
        </Button>
      )}
      {desktop.move && (
        <DesktopMoveDialog
          workspace={worktreeId}
          layout={desktop.layout}
          tree={desktop.move.tree}
          save={desktop.save}
          move={desktop.move}
          close={() => desktop.setMove(null)}
          assign={desktop.assign}
        />
      )}
      {desktop.available && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="self-start text-muted-foreground"
          aria-pressed={desktop.enabled}
          onClick={desktop.toggle}
        >
          {desktop.failed
            ? t('sidebar.desktopTree.failed', 'Read failed. Show flat list')
            : desktop.loading
              ? t('sidebar.desktopTree.loading', 'Reading Claude sessions...')
              : desktop.enabled && !desktopTree
                ? t('sidebar.desktopTree.empty', 'No links. Show flat list')
                : desktop.enabled
                  ? t('sidebar.desktopTree.flat', 'Show flat list')
                  : t('sidebar.desktopTree.group', 'Group by Claude parent')}
        </Button>
      )}
    </>
  )
}
