import { useState, type ReactElement } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { useChatSplitStore } from './chat-split-state'
import { placeChatInWorkbench } from './chat-split-placement'
import type { ChatSplitReference } from './chat-split-reference'
import { ChatSplitReplacementLabel } from './ChatSplitReplacementLabel'

export function ChatSplitReplacementPicker({
  reference,
  children
}: {
  reference: ChatSplitReference
  children: ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent side="right" className="w-72">
        <p className="px-2 py-1.5 text-xs font-medium">
          {t('chatSplit.chooseReplacement', 'Choose a panel to replace')}
        </p>
        {split.panes.map((pane, index) => {
          return (
            <Button
              key={pane.id}
              variant="ghost"
              size="menu"
              className="w-full justify-start"
              onClick={() => {
                if (placeChatInWorkbench(reference, pane.id)) {
                  setOpen(false)
                }
              }}
            >
              <span className="truncate">
                <ChatSplitReplacementLabel reference={pane.reference} number={index + 1} />
              </span>
            </Button>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
