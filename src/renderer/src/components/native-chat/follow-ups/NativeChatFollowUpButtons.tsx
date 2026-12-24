import { useContext, useId, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  splitNativeChatFollowUps,
  type NativeChatFollowUp
} from '#shared/native-chat/follow-ups/native-chat-follow-ups'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'
import {
  NativeChatFollowUpsContext,
  type NativeChatFollowUps,
  type NativeChatFollowUpSource
} from './native-chat-follow-ups'

/** A row's words as they draw: the chat's latest finished reply gives its closing `next` fence to
 *  buttons; every other row, and one with nothing to offer, keeps its words whole. */
export function useNativeChatRowFollowUps(
  message: NativeChatMessage,
  words: string
): { text: string; buttons: React.JSX.Element | null } {
  const chat = useContext(NativeChatFollowUpsContext)
  // A subagent's sheet draws the same rows as read-only history.
  const inSheet = useContext(NativeChatInSubagentSheet)
  const offers =
    !inSheet &&
    chat?.reply?.itemId === message.id &&
    chat.reply.revision === message.journalRevision
  const split = useMemo(() => (offers ? splitNativeChatFollowUps(words) : null), [offers, words])
  return chat?.reply && split
    ? {
        text: split.text,
        buttons: (
          <NativeChatFollowUpButtons
            followUps={split.followUps}
            source={{ sessionId: chat.sessionId, ...chat.reply }}
            ready={chat.ready}
            send={chat.send}
          />
        )
      }
    : { text: words, buttons: null }
}

export function NativeChatFollowUpButtons({
  followUps,
  source,
  ready,
  send
}: Pick<NativeChatFollowUps, 'ready' | 'send'> & {
  followUps: readonly NativeChatFollowUp[]
  source: NativeChatFollowUpSource
}): React.JSX.Element {
  return (
    <div className="mt-3 flex select-none flex-wrap gap-2">
      {followUps.map((followUp) => (
        <NativeChatFollowUpButton
          key={followUp.prompt}
          followUp={followUp}
          disabled={!ready}
          onPress={(hadFocus) => send(source, followUp.prompt, hadFocus)}
        />
      ))}
    </div>
  )
}

/** The whole prompt shows on hover and keyboard focus, so nobody sends words they haven't seen. */
function NativeChatFollowUpButton({
  followUp: { label, prompt, reason },
  disabled,
  onPress
}: {
  followUp: NativeChatFollowUp
  disabled: boolean
  onPress: (hadFocus: boolean) => void
}): React.JSX.Element {
  const descriptionId = useId()
  const description = (
    <>
      <span className="block">{prompt}</span>
      {reason ? <span className="mt-1 block opacity-70">{reason}</span> : null}
    </>
  )
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-describedby={descriptionId}
            // Why aria-disabled: a natively disabled button takes no focus or hover, hiding the prompt.
            aria-disabled={disabled || undefined}
            onClick={
              disabled
                ? undefined
                : (event) =>
                    onPress(event.currentTarget === event.currentTarget.ownerDocument.activeElement)
            }
          >
            {label}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4} wrap="normal" className="max-w-sm wrap-anywhere">
          {description}
        </TooltipContent>
      </Tooltip>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </>
  )
}
