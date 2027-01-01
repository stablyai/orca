import { useRef, useState } from 'react'
import { ChevronDown, Zap } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerArgumentsText } from '#shared/agent-launch/picker/agent-launch-picker-authority'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit
} from '#shared/agent-launch/picker/agent-launch-picker-edits'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import {
  agentLaunchSetupSummaryParts,
  useAgentLaunchSetupState,
  useDemandSetupModelEfforts
} from './agent-launch-setup-state'

/** What a launch runs on, as the chat composer shows it; opens the models, effort and speed. */
export function AgentLaunchModelButton({
  entry,
  draft,
  getDraft,
  disabled,
  onDraftChange,
  onClosed
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  getDraft: () => AgentPickerDraft | undefined
  disabled?: boolean
  onDraftChange: (draft: AgentPickerDraft) => void
  onClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const interactedOutside = useRef(false)
  const state = useAgentLaunchSetupState(entry, draft, disabled, true)
  useDemandSetupModelEfforts(entry, state.currentModel)
  const { model, level, fast } = agentLaunchSetupSummaryParts(entry, state)
  const launchArguments =
    entry.agent === 'gajae-code' ? agentPickerArgumentsText(entry, draft) : undefined
  const label =
    model ??
    (state.modelInArguments
      ? entry.label
      : t('agentPicker.useAgentDefault', '{{agent}} default', { agent: entry.label }))
  const commitPendingArguments = () => {
    const current = getDraft()
    if (!disabled && current?.pendingArguments !== undefined) {
      onDraftChange(acceptAgentPickerArguments(entry, current))
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          interactedOutside.current = false
        } else {
          commitPendingArguments()
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost-muted-disclosure"
          size="toolbar"
          disabled={disabled}
          aria-label={[entry.label, label, level, fast ? say('fast') : undefined]
            .filter(Boolean)
            .join(', ')}
          className="min-w-24 max-w-full shrink"
        >
          <AgentIcon agent={entry.agent} size={14} />
          <span className="truncate font-medium text-foreground" title={label}>
            {label}
          </span>
          {level ? <span className="shrink-0">{level}</span> : null}
          {fast ? <Zap className="size-3 fill-current text-foreground" /> : null}
          <ChevronDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        tone="menu"
        wheelScroll
        aria-label={t('agentPicker.configure', 'Configure {{agent}}', { agent: entry.label })}
        // Above the submenu that holds the card, as the prompt's own menus are.
        className="z-[70] flex max-h-(--radix-popover-content-available-height) w-104 max-w-[calc(100vw-1rem)] flex-col"
        onInteractOutside={(event) => {
          if (event.target instanceof Node && !trigger.current?.contains(event.target)) {
            interactedOutside.current = true
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (!interactedOutside.current) {
            onClosed()
          }
        }}
      >
        <AgentLaunchSetupPanel
          {...{ entry, draft, getDraft, disabled, onDraftChange }}
          onPickModel={(next) => {
            onDraftChange(next)
            setOpen(false)
          }}
          onUse={(next) => {
            if (!disabled && getDraft()?.pendingArguments !== undefined) {
              onDraftChange(next)
            }
            setOpen(false)
          }}
        >
          {entry.agent === 'gajae-code' && (
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t('agentPicker.arguments', 'Arguments')}
              <Input
                value={
                  draft.pendingArguments ?? draft.acceptedEdits?.arguments ?? launchArguments ?? ''
                }
                disabled={disabled || launchArguments === undefined}
                spellCheck={false}
                onChange={(event) => {
                  const current = getDraft()
                  if (current) {
                    onDraftChange(
                      applyAgentPickerEdit(entry, current, {
                        kind: 'arguments',
                        text: event.target.value
                      })
                    )
                  }
                }}
                onBlur={commitPendingArguments}
              />
            </label>
          )}
        </AgentLaunchSetupPanel>
      </PopoverContent>
    </Popover>
  )
}
