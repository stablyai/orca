import { ClipboardCopy, PanelLeftClose } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getFilteredCombinedDiffFileTreeEntries } from './combined-diff-file-tree-filter'

export function CombinedDiffFileTreeHeader({
  copyFilters,
  empty,
  onCollapse
}: {
  copyFilters: Parameters<typeof getFilteredCombinedDiffFileTreeEntries>[0] | null
  empty: boolean
  onCollapse: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const copyLabel = t(
    'auto.components.editor.CombinedDiffFileTree.copyFilteredPaths',
    'Copy filtered file paths'
  )
  async function copyPaths(): Promise<void> {
    if (!copyFilters) {
      return
    }
    const entries = getFilteredCombinedDiffFileTreeEntries(copyFilters)
    // Copy from entries, not rows: a file can be virtualized, collapsed, or listed in two sections.
    const paths = [...new Set(entries.map((entry) => entry.path))]
    if (paths.length === 0) {
      return
    }
    try {
      await window.api.ui.writeClipboardText(paths.join('\n'))
      toast.success(
        t('auto.components.editor.CombinedDiffFileTree.filteredPathsCopied', 'File paths copied')
      )
    } catch {
      toast.error(
        t(
          'auto.components.editor.CombinedDiffFileTree.filteredPathsCopyFailed',
          'Could not copy file paths'
        )
      )
    }
  }
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
      <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        {t('auto.components.editor.CombinedDiffFileTree.481e63ca52', 'Files')}
      </div>
      <div className="flex items-center gap-1">
        {copyFilters && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={copyLabel}
                disabled={empty}
                onClick={() => void copyPaths()}
              >
                <ClipboardCopy className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {copyLabel}
            </TooltipContent>
          </Tooltip>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t(
            'auto.components.editor.CombinedDiffFileTree.21783df79f',
            'Collapse file tree'
          )}
          onClick={onCollapse}
        >
          <PanelLeftClose className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
