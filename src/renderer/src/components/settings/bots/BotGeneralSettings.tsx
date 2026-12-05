import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmBotAgentSwitch } from '@/components/bots/bot-home-chat-confirm'
import { useBotAgentMenu } from '@/components/bots/use-bot-agent-choices'
import {
  BotAgentLaunchPicker,
  botAgentPermissionModes,
  type BotAgentSetup
} from '@/components/bots/BotAgentLaunchPicker'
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
import { openBotChat, openBotHomeTab } from '@/lib/bot-catalog'
import type { AgentChatPermissionMode } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { chatAsksNoApprovals } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  botHomeMode,
  isBotNativeChatAgent,
  type Bot,
  type BotHomeMode
} from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBotSettingsModel } from './use-bot-settings-model'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

function sameLaunch(left: Bot['launch'], right: Bot['launch']): boolean {
  const optionsOf = (launch: Bot['launch']) =>
    Object.entries(launch?.options ?? {}).sort(([a], [b]) => a.localeCompare(b))
  return (
    (left?.model ?? null) === (right?.model ?? null) &&
    JSON.stringify(optionsOf(left)) === JSON.stringify(optionsOf(right))
  )
}

/** Agent and model: the picker, under its label at any width; switching agents asks first. */
export function BotAgentSettings({ bot, update }: { bot: Bot; update: Update }): React.JSX.Element {
  const t = useTranslate()
  const menu = useBotAgentMenu(bot.hostId, true, bot.agent)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const defaultModelHint = useBotSettingsModel(bot, worktreeId)
  const confirmAgentSwitch = useConfirmBotAgentSwitch()
  const currentHomeMode = botHomeMode(bot)
  // The permission has its own subpage; the picker sets the agent and what it runs on.
  const setAgentSetup = async ({ agent, homeMode, launch }: BotAgentSetup): Promise<void> => {
    const nextHomeMode: BotHomeMode = isBotNativeChatAgent(agent)
      ? (homeMode ?? currentHomeMode)
      : 'cli'
    if (agent === bot.agent && nextHomeMode === currentHomeMode && sameLaunch(launch, bot.launch)) {
      return
    }
    if (agent === bot.agent && nextHomeMode === currentHomeMode) {
      await update({ launch: launch ?? null })
      return
    }
    if (agent !== bot.agent && !(await confirmAgentSwitch(bot, agent))) {
      return
    }
    const supportedPermissions = botAgentPermissionModes(agent, nextHomeMode)
    const clearPerm = Boolean(
      bot.permissionMode && !supportedPermissions.includes(bot.permissionMode)
    )
    const updated = await update({
      agent,
      homeMode: nextHomeMode,
      launch: launch ?? null,
      ...(clearPerm ? { permissionMode: null } : {})
    })
    if (!updated) {
      return
    }
    // The Home Chat starts fresh now, not on its next message, so its tab already runs the new agent.
    const reopened = nextHomeMode === 'cli' ? openBotHomeTab(updated) : openBotChat(updated)
    await reopened.catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  return (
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
          value={{
            agent: bot.agent,
            homeMode: currentHomeMode,
            launch: bot.launch,
            permissionMode: bot.permissionMode
          }}
          worktreeId={worktreeId}
          defaultModelHint={defaultModelHint}
          withPermission={false}
          onChange={(setup) => void setAgentSetup(setup)}
        />
      </div>
    </SettingsInsetGroup>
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
  const homeMode = botHomeMode(bot)
  const supportedModes = botAgentPermissionModes(bot.agent, homeMode)
  const asksNoApprovals =
    (homeMode === 'ui' && chatAsksNoApprovals(bot.agent)) || supportedModes.length === 0
  const saved = bot.permissionMode
    ? (supportedModes.find((candidate) => candidate === bot.permissionMode) ??
      (supportedModes.includes('ask') ? 'ask' : null))
    : null
  const current: AgentChatPermissionMode | null = asksNoApprovals ? 'full-access' : saved
  const modes: readonly AgentChatPermissionMode[] = asksNoApprovals
    ? ['full-access']
    : supportedModes
  const options: readonly (AgentChatPermissionMode | null)[] = asksNoApprovals
    ? ['full-access']
    : [null, ...modes]
  const picked = (on: boolean): React.ReactNode =>
    on ? <Check aria-hidden className="size-4 text-foreground" /> : null
  const handleRadioKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    value: AgentChatPermissionMode | null
  ): void => {
    if (asksNoApprovals || options.length <= 1) {
      return
    }
    const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight'
    const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
    if (!forward && !backward) {
      return
    }
    event.preventDefault()
    const index = Math.max(0, options.indexOf(value))
    const nextIndex = (index + (forward ? 1 : -1) + options.length) % options.length
    const nextValue = options[nextIndex] ?? null
    const radios = event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    radios?.[nextIndex]?.focus()
    void update({ permissionMode: nextValue })
  }
  const choice = (
    key: string,
    value: AgentChatPermissionMode | null,
    on: boolean,
    row: Omit<React.ComponentProps<typeof SettingsInsetRow>, 'end' | 'onOpen'>
  ): React.JSX.Element => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={on}
      tabIndex={asksNoApprovals ? -1 : on ? 0 : -1}
      data-row-icon={row.icon ? '' : undefined}
      disabled={asksNoApprovals}
      onClick={() => void update({ permissionMode: value })}
      onKeyDown={(event) => handleRadioKeyDown(event, value)}
      className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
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
          : choice('inherit', null, current === null, {
              title: t('settings.bots.permissionSameAsChats', 'Same as chats'),
              detail: t(
                'settings.bots.permissionSameAsChatsDescription',
                'Starts like any new chat, from your chat permission setting.'
              )
            })}
        {modes.map((mode) => {
          const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
          return choice(mode, mode, current === mode, {
            icon: <Icon />,
            title: nativeChatPermissionModeLabel(mode, t),
            detail: nativeChatPermissionModeDescription(mode, bot.agent, t)
          })
        })}
      </SettingsInsetGroup>
    </div>
  )
}
