import { Eraser, Minimize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { NativeChatComposerControl } from './NativeChatComposerToolbar'

export type NativeChatConversationAction = { label: string; run: () => void }

function renderButton(label: string, icon: React.ReactNode, disabled: boolean, run: () => void) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          disabled={disabled}
          onClick={(event) => {
            // As Send: a double-click's second press must not run the command twice.
            if (event.detail <= 1) {
              run()
            }
          }}
          className="pointer-coarse:size-11"
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The composer's mouse equivalents of `/clear` and `/compact`, for whichever the catalog offers. */
export function nativeChatConversationControls(args: {
  clear?: NativeChatConversationAction
  compact?: NativeChatConversationAction
  disabled: boolean
}): NativeChatComposerControl[] {
  const control = (
    id: string,
    icon: React.ReactNode,
    action: NativeChatConversationAction | undefined
  ): NativeChatComposerControl[] =>
    action
      ? [
          {
            id,
            priority: 3,
            content: renderButton(action.label, icon, args.disabled, action.run),
            overflow: (close: () => void) =>
              renderButton(action.label, icon, args.disabled, () => {
                action.run()
                close()
              })
          }
        ]
      : []
  return [
    ...control('clear-conversation', <Eraser className="size-4" />, args.clear),
    ...control('compact-conversation', <Minimize2 className="size-4" />, args.compact)
  ]
}
