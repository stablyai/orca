import { useContext } from 'react'
import { Square } from 'lucide-react'
import { NativeChatPendingIcon } from '@/components/native-chat/queue/NativeChatPendingIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatToolCallBlock } from '#shared/native-chat/native-chat-types'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { NativeChatCommandStopContext } from './native-chat-command-stop'

/** Ends the running command it sits beside; where only the turn can be ended, its words say so. */
export function NativeChatStopCommandButton({
  call
}: {
  call: NativeChatToolCallBlock | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const control = useContext(NativeChatCommandStopContext)
  const callId = call?.callId
  if (!control || !callId || call.state !== 'running' || !isCommandToolName(call.name)) {
    return null
  }
  const stopping = control.isStopping(callId)
  const command = control.ends === 'command'
  const label = stopping
    ? t('components.native-chat.status.stopping', 'Stopping…')
    : command
      ? t('components.native-chat.tool.stopCommand', 'Stop command')
      : t('components.native-chat.tool.stopTurn', 'Stop turn')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-native-chat-stop-command={control.ends}
          // Kept focusable while stopping, so the keyboard keeps its place.
          aria-disabled={stopping || undefined}
          className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-60"
          onClick={() => {
            if (!stopping) {
              control.stop(callId)
            }
          }}
        >
          <NativeChatPendingIcon pending={stopping} className="size-3">
            <Square aria-hidden className="size-3 fill-current" />
          </NativeChatPendingIcon>
          {label}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {command
          ? t(
              'components.native-chat.tool.stopCommandHint',
              'End this command. The agent carries on.'
            )
          : t(
              'components.native-chat.tool.stopTurnHint',
              "End the agent's turn, and this command with it."
            )}
      </TooltipContent>
    </Tooltip>
  )
}
