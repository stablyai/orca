// A bot's general settings, one subpage each: its agent and model, and its permissions.
import { ArrowDown, ArrowUp, Check, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useConfirmBotAgentSwitch } from '@/components/bots/bot-home-chat-confirm'
import { useBotAgentMenu } from '@/components/bots/use-bot-agent-choices'
import { BotAgentLaunchPicker, type BotAgentSetup } from '@/components/bots/BotAgentLaunchPicker'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import {
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel
} from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import { openBotChat } from '@/lib/bot-catalog'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { Bot, BotAgent } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBotSettingsModel } from './use-bot-settings-model'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

/** Agent and model: the picker, under its label at any width; switching agents asks first. */
export function BotAgentSettings({ bot, update }: { bot: Bot; update: Update }): React.JSX.Element {
  const t = useTranslate()
  const menu = useBotAgentMenu(bot.hostId, true, bot.agent)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const defaultModelHint = useBotSettingsModel(bot, worktreeId)
  const confirmAgentSwitch = useConfirmBotAgentSwitch()
  // The permission has its own subpage; the picker sets the agent and what it runs on.
  const setAgentSetup = async ({ agent, launch }: BotAgentSetup): Promise<void> => {
    if (agent === bot.agent) {
      if (JSON.stringify(launch) !== JSON.stringify(bot.launch)) {
        await update({ launch: launch ?? null })
      }
      return
    }
    if (
      !(await confirmAgentSwitch(bot, agent)) ||
      !(await update({ agent, launch: launch ?? null }))
    ) {
      return
    }
    // The Home Chat starts fresh now, not on its next message, so its tab already runs the new agent.
    await openBotChat(bot).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const fallbacks = bot.fallbackAgents ?? []
  const availableFallbacks = menu.choices.filter((choice) => !fallbacks.includes(choice))
  const saveFallbacks = (next: BotAgent[]) => {
    void update({ fallbackAgents: next.length > 0 ? next : null })
  }
  const moveFallback = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= fallbacks.length) {
      return
    }
    const next = [...fallbacks]
    const [moved] = next.splice(index, 1)
    if (moved) {
      next.splice(target, 0, moved)
      saveFallbacks(next)
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <SettingsInsetGroup>
        <div className="flex flex-col gap-2 px-3 py-2.5">
          <div className="min-w-0 text-[13px]">
            <div className="font-medium leading-[18px]">{t('settings.bots.agent', 'Agent')}</div>
            <p className="text-xs leading-4 text-muted-foreground">
              {t(
                'settings.bots.agentModelDescription',
                'Used for bot conversations and automations. A new model applies to new conversations; the Home Chat keeps its current one.'
              )}
            </p>
          </div>
          <BotAgentLaunchPicker
            model={menu.model}
            choices={menu.choices}
            value={{ agent: bot.agent, launch: bot.launch, permissionMode: bot.permissionMode }}
            worktreeId={worktreeId}
            defaultModelHint={defaultModelHint}
            withPermission={false}
            onChange={(setup) => void setAgentSetup(setup)}
          />
        </div>
      </SettingsInsetGroup>
      <SettingsInsetGroup>
        <div className="flex flex-col gap-2 px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 text-[13px]">
              <div className="font-medium leading-[18px]">
                {t('settings.bots.fallbackAgents', 'Fallback order')}
              </div>
              <p className="text-xs leading-4 text-muted-foreground">
                {t(
                  'settings.bots.fallbackAgentsDescription',
                  'When a chat hits a usage limit, Orca automatically continues it on the next agent with quota left.'
                )}
              </p>
            </div>
            {availableFallbacks.length > 0 && fallbacks.length < 10 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="xs" className="shrink-0">
                    <Plus className="size-3.5" />
                    {t('settings.bots.addFallbackAgent', 'Add')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {availableFallbacks.map((candidate) => (
                    <DropdownMenuItem
                      key={candidate}
                      onSelect={() => saveFallbacks([...fallbacks, candidate])}
                    >
                      <AgentIcon agent={candidate} className="size-4" />
                      <span>{getAgentLabel(candidate)}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          {fallbacks.length > 0 ? (
            <div className="flex flex-col divide-y divide-border rounded-md border border-border">
              {fallbacks.map((agent, index) => (
                <div
                  key={agent}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[13px]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-4 text-xs text-muted-foreground">{index + 1}.</span>
                    <AgentIcon agent={agent} className="size-4 shrink-0" />
                    <span className="truncate">{getAgentLabel(agent)}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === 0}
                      aria-label={t('settings.bots.moveFallbackUp', 'Move up')}
                      onClick={() => moveFallback(index, -1)}
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === fallbacks.length - 1}
                      aria-label={t('settings.bots.moveFallbackDown', 'Move down')}
                      onClick={() => moveFallback(index, 1)}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('settings.bots.removeFallbackAgent', 'Remove')}
                      onClick={() => saveFallbacks(fallbacks.filter((entry) => entry !== agent))}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('settings.bots.noFallbackAgents', 'No fallback agents configured.')}
            </p>
          )}
        </div>
      </SettingsInsetGroup>
    </div>
  )
}

/** The bot's starting permission for new sessions; "Same as chats" follows the chat setting. */
export function BotPermissionSettings({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const support = agentChatPermissionModes(bot.agent)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const saved =
    support && bot.permissionMode
      ? savedChatPermissionMode(support, bot.permissionMode)
      : bot.permissionMode
  // An agent that asks no approvals only ever runs with full access.
  const current: AgentChatPermissionMode | null = asksNoApprovals ? 'full-access' : (saved ?? null)
  const modes: readonly AgentChatPermissionMode[] = asksNoApprovals
    ? ['full-access']
    : (support?.modes ?? AGENT_CHAT_PERMISSION_MODES)
  const picked = (on: boolean): React.ReactNode =>
    on ? <Check aria-hidden className="size-4 text-foreground" /> : null
  const choice = (
    key: string,
    on: boolean,
    row: Omit<React.ComponentProps<typeof SettingsInsetRow>, 'end' | 'onOpen'>,
    select: () => void
  ): React.JSX.Element => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={on}
      data-inset-row=""
      data-row-icon={row.icon ? '' : undefined}
      disabled={asksNoApprovals}
      onClick={select}
      className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 disabled:pointer-events-none"
    >
      <SettingsInsetRow {...row} wrapDetail end={picked(on)} />
    </button>
  )
  return (
    <div role="radiogroup" aria-label={t('settings.bots.permissions', 'Permissions')}>
      <SettingsInsetGroup
        foot={
          asksNoApprovals
            ? undefined
            : t(
                'settings.bots.permissionsDescription',
                'The starting permission for new sessions. Anything beyond it asks in the session.',
                { name: bot.name }
              )
        }
      >
        {asksNoApprovals
          ? null
          : choice(
              'inherit',
              current === null,
              {
                title: t('settings.bots.permissionSameAsChats', 'Same as chats'),
                detail: t(
                  'settings.bots.permissionSameAsChatsDescription',
                  'Starts like any new chat, from your chat permission setting.'
                )
              },
              () => void update({ permissionMode: null })
            )}
        {modes.map((mode) => {
          const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
          return choice(
            mode,
            current === mode,
            {
              icon: <Icon />,
              title: nativeChatPermissionModeLabel(mode, t),
              detail: nativeChatPermissionModeDescription(mode, bot.agent, t)
            },
            () => void update({ permissionMode: mode })
          )
        })}
      </SettingsInsetGroup>
    </div>
  )
}
