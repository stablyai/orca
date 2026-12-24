import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  usePluginCommands,
  type ActivePluginCommand
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'

function plainDraft(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= 8000 &&
    !text.startsWith('/') &&
    !text.includes(String.fromCharCode(0)) &&
    !/\uFFFC|\]\((?:orca-image|orca-paste|bot|bot-chat):/u.test(text)
  )
}

async function requestRewrite(
  command: ActivePluginCommand,
  args: { text: string; agent?: string; model?: string }
): Promise<string> {
  try {
    const result: unknown = await window.api.plugins.invokeCommand({
      pluginKey: command.pluginKey,
      commandId: command.id,
      args
    })
    return result &&
      typeof result === 'object' &&
      'text' in result &&
      typeof result.text === 'string'
      ? result.text.replace(/\r\n?/g, '\n').trim()
      : ''
  } catch {
    return ''
  }
}

export function useComposerRewrite(
  inputRef: RefObject<NativeChatComposerInput | null> | undefined,
  scope: string | undefined,
  agent: string | undefined,
  model: string | undefined
) {
  const t = useTranslate()
  const commands = usePluginCommands().filter(
    (command) =>
      command.id === 'composer.rewrite' &&
      command.context === 'global' &&
      command.handler.type === 'worker' &&
      !command.replaces
  )
  const [pending, setPending] = useState<string | null>(null)
  const active = useRef(false)
  const enabled =
    !!inputRef && (!pending || commands.some((command) => command.pluginKey === pending))
  useLayoutEffect(
    () => () => {
      active.current = false
    },
    [enabled, inputRef, scope, agent, model]
  )

  if (!inputRef || !commands.length) {
    return null
  }

  async function rewrite(command: ActivePluginCommand) {
    const input = inputRef?.current
    if (!input || input.disabled || pending || active.current) {
      return
    }
    const target = input.captureRewrite?.()
    if (!target || !plainDraft(target.text)) {
      toast.error(
        t(
          'components.native-chat.composer.rewritePlain',
          'Choose up to 8,000 characters of plain text to rewrite.'
        )
      )
      return
    }
    active.current = true
    setPending(command.pluginKey)
    const text = await requestRewrite(command, {
      text: target.text,
      ...(agent ? { agent } : {}),
      ...(model ? { model } : {})
    })
    setPending(null)
    if (!active.current) {
      return
    }
    active.current = false
    if (inputRef?.current !== input || input.disabled) {
      return
    }
    if (!plainDraft(text)) {
      toast.error(
        t('components.native-chat.composer.rewriteFailed', 'Could not rewrite the draft.')
      )
    } else if (text !== target.text && !target.replace(text)) {
      toast.info(
        t('components.native-chat.composer.rewriteSkipped', 'Draft changed. Kept your edits.')
      )
    }
  }

  const single = commands.length === 1 ? commands[0] : undefined
  const action = t('components.native-chat.composer.rewrite', 'Rewrite selection or draft')
  const label = single ? `${action} · ${single.pluginName}` : action
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="pointer-coarse:size-11"
      aria-label={label}
      aria-busy={!!pending}
      disabled={!!pending}
      onMouseDown={(event) => event.preventDefault()}
      onClick={single ? () => void rewrite(single) : undefined}
    >
      {pending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
    </Button>
  )
  if (single) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        {commands.map((command) => (
          <DropdownMenuItem key={command.pluginKey} onSelect={() => void rewrite(command)}>
            {command.pluginName}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
