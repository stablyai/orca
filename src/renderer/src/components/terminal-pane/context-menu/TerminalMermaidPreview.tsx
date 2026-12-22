import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import MermaidBlock from '@/components/editor/diagrams/MermaidBlock'
import { useMermaidDiagramExpand } from '@/components/editor/diagrams/use-mermaid-diagram-expand'
import { useTranslate } from '@/i18n/use-translate'

export default function TerminalMermaidPreview({
  content,
  onClose,
  onRestoreTerminalFocus
}: {
  content: string
  onClose: () => void
  onRestoreTerminalFocus: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const expand = useMermaidDiagramExpand()
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onRestoreTerminalFocus()
        }}
      >
        <div className="border-b pr-8">
          <SheetHeader>
            <SheetTitle>
              {t(
                'auto.components.editor.rich.markdown.slash.commands.e516d3f6e3',
                'Mermaid Diagram'
              )}
            </SheetTitle>
          </SheetHeader>
        </div>
        <div className="mermaid-viewer min-h-0 flex-1 overflow-auto scrollbar-editor">
          <div className="mermaid-viewer-canvas">
            <MermaidBlock content={content} onExpand={expand} />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
