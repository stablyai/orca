import React from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { ListChecks } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { countRichMarkdownTasks } from './rich-markdown-task-progress'

export function RichMarkdownTaskProgress({ editor }: { editor: Editor }): React.JSX.Element | null {
  const t = useTranslate()
  const progress = useEditorState({
    editor,
    selector: ({ editor: currentEditor }) => countRichMarkdownTasks(currentEditor.state.doc)
  })
  if (!progress || progress.total === 0) {
    return null
  }
  const { done, total } = progress
  const label = t(
    'auto.components.editor.RichMarkdownTaskProgress.summary',
    '{{done}} of {{total}} tasks done',
    { done, total }
  )
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="rich-markdown-task-progress"
            role="status"
            aria-label={label}
            data-complete={done === total}
          >
            <ListChecks className="size-3.5" />
            {done}/{total}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
