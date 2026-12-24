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
  transport
}: {
  agent: AgentType
  worktreeId: string
  transport: NativeChatStructuredComposerTransport
}): React.JSX.Element | null {
  const prompts = useNativeChatPinnedPrompts(agent, worktreeId)
  const send = useNativeChatPinnedPromptSend(agent, transport)
  return prompts.length > 0 ? (
    <NativeChatPinnedPromptButtons
      prompts={prompts}
      blockedReason={transport.sendBlockedReason}
      disabled={transport.sendOut === true || transport.sendBlockedReason !== undefined}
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
    <div className="native-chat-composer-gutter shrink-0 bg-chat-pane pt-2">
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
      <Tooltip>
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
        <TooltipContent side="top" sideOffset={4} wrap="normal" className="max-w-sm wrap-anywhere">
          <span className="line-clamp-6">{description}</span>
        </TooltipContent>
      </Tooltip>
      <span id={descriptionId} className="sr-only">
        {description}
      </span>
    </>
  )
}
