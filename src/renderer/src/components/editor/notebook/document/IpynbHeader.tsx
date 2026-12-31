import { Save } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { IpynbToolbarButton } from '../cells/IpynbCellToolbar'
import { IpynbKernelToolbar } from '../kernel/IpynbKernelToolbar'

export function IpynbHeader({
  filePath,
  rootPath,
  notebook,
  canRun,
  onRunAll,
  onClearOutputs,
  onSave
}: {
  filePath: string
  rootPath: string | null
  notebook: ParsedIpynb
  canRun: boolean
  onRunAll: () => void
  onClearOutputs: () => void
  onSave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const saveShortcut = useShortcutKeyDetails('editor.save')
  return (
    <div
      data-ipynb-header
      className="sticky top-0 z-10 flex items-center gap-3 border-b border-border/60 bg-background/95 px-4 py-2 text-xs text-muted-foreground backdrop-blur"
    >
      <span className="font-medium text-foreground">{filePath.split(/[/\\]/).pop()}</span>
      <span>
        {t('auto.components.editor.IpynbViewer.cellCount', '{{count}} cells', {
          count: notebook.cells.length,
          defaultValue_one: '{{count}} cell'
        })}
      </span>
      <span>{notebook.language}</span>
      <div className="ml-auto flex items-center gap-2">
        {canRun ? (
          <IpynbKernelToolbar
            filePath={filePath}
            rootPath={rootPath}
            onRunAll={onRunAll}
            onClearAll={onClearOutputs}
          />
        ) : null}
        <IpynbToolbarButton
          label={t('auto.components.editor.IpynbViewer.15ec40a735', 'Save notebook')}
          shortcut={saveShortcut}
          onClick={onSave}
        >
          <Save className="size-3.5" />
        </IpynbToolbarButton>
      </div>
    </div>
  )
}
