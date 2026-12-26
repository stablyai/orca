import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { useNativeChatPinnedPromptSend } from './use-native-chat-pinned-prompt-send'
import { useNativeChatPinnedPrompts } from './use-native-chat-pinned-prompts'

/** Saved prompts the person pinned in Settings, one press each, above the message box. */
export function NativeChatPinnedPrompts({
  agent,
  worktreeId,
  transport,
  sendsWait
}: {
  agent: AgentType
  worktreeId: string
  transport: NativeChatStructuredComposerTransport
  /** The agent is at work, so a message sent now should wait its turn. */
  sendsWait: boolean
}): React.JSX.Element | null {
  // With another agent picked, the next message goes there, so its prompts are the ones on offer.
  const recipient = transport.harnessSwitch?.targetSelection?.agent ?? agent
  const prompts = useNativeChatPinnedPrompts(recipient, worktreeId)
  const send = useNativeChatPinnedPromptSend(agent, transport)
  // Where the chat can't queue, a press would cut into the running turn. A picked agent's always waits.
  const wouldInterrupt =
    sendsWait &&
    transport.harnessSwitch?.pickedTargetSelection === undefined &&
    transport.sendFollowUp?.action === 'steer' &&
    !transport.sendFollowUp.offersChoice
  return prompts.length > 0 ? (
    <NativeChatPinnedPromptButtons
      prompts={prompts}
      blockedReason={transport.sendBlockedReason}
      disabled={
        wouldInterrupt ||
        transport.sendOut === true ||
        transport.sessionPending === true ||
        transport.sendBlockedReason !== undefined
      }
      onSend={(prompt) => void send(prompt)}
    />
  ) : null
}

export function NativeChatPinnedPromptButtons({
  prompts,
  disabled,
  blockedReason,
  onSend
}: {
  prompts: readonly Pick<TerminalAgentQuickCommand, 'id' | 'label' | 'prompt'>[]
  disabled: boolean
  blockedReason?: string
  onSend: (prompt: string) => void
}): React.JSX.Element {
  return (
    // An async question's card leaves the message box open to answer it; a pinned prompt is no answer.
    <div
      data-native-chat-pinned-prompts=""
      className="native-chat-composer-gutter shrink-0 bg-chat-pane pt-2 [[data-native-chat-dock-contents]~&]:hidden"
    >
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) select-none flex-wrap gap-1.5">
        {prompts.map(({ id, label, prompt }) => (
          <PinnedPromptButton
            key={id}
            label={label}
            description={blockedReason ?? prompt}
            disabled={disabled}
            onPress={() => onSend(prompt)}
          />
        ))}
      </div>
    </div>
  )
}

function PinnedPromptButton({
  label,
  description,
  disabled,
  onPress
}: {
  label: string
  description: string
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const descriptionId = useId()
  return (
    <>
      {/* Hoverable, so a prompt taller than the window can be scrolled. */}
      <Tooltip disableHoverableContent={false}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-w-56 min-w-0"
            aria-describedby={descriptionId}
            // Why aria-disabled: a natively disabled button takes no focus or hover, hiding the reason.
            aria-disabled={disabled || undefined}
            onClick={(event) => {
              // A double click's second press would queue the prompt again behind the first.
              if (!disabled && event.detail < 2) {
                onPress()
              }
            }}
          >
            <span className="truncate">{label}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          sideOffset={4}
          wrap="normal"
          className="pointer-events-auto max-w-sm wrap-anywhere"
        >
          <div className="scrollbar-sleek max-h-[min(24rem,50vh)] overflow-y-auto whitespace-pre-wrap">
            {description}
          </div>
        </TooltipContent>
      </Tooltip>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </>
  )
}
