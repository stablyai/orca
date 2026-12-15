// A bot's general settings, one subpage each: its agent and model, and its permissions.
import { useContext } from 'react'
import { Check, Settings, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { PermissionDefaultBadge } from '@/components/agent/launch-settings/AgentPermissionChoiceItems'
import { useConfirmBotAgentSwitch } from '@/components/bots/bot-home-chat-confirm'
import { useBotAgentMenu } from '@/components/bots/use-bot-agent-choices'
import { BotAgentLaunchPicker, type BotAgentSetup } from '@/components/bots/BotAgentLaunchPicker'
import {
  botDefaultPermissionBadgeLabel,
  botDefaultPermissionLabel,
  botDefaultPermissionOfflineLabel,
  botDefaultPermissionTooltip,
  botDefaultPermissionUnknownLabel
} from '@/components/bots/bot-default-permission-copy'
import { botAgentLabel, botErrorMessage } from '@/components/bots/bot-presentation'
import { useBotComputerLabel, useBotHostLabel } from '@/components/bots/use-bot-host-label'
import { useBotDefaultPermission } from '@/components/bots/use-bot-new-chat-permission'
import { useBotComputerName } from '@/components/bots/settings-view/BotComputerPage'
import { chatUnavailableLabel } from '@/components/agent/launch-menu/agent-menu-row-presentation'
import {
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel
} from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import {
  SettingsControlsOffContext,
  SettingsInsetGroup
} from '@/components/bots/settings-view/BotSettingsRows'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { useTranslate } from '@/i18n/use-translate'
import { openBotChat } from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { botTarget } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { botSavedAgentUnavailable } from '../../../../../shared/bots/bot-agent-choices'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBotSettingsModel } from './use-bot-settings-model'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

/** Agent and model: the picker, under its label at any width; switching agents asks first. */
export function BotAgentSettings({ bot, update }: { bot: Bot; update: Update }): React.JSX.Element {
  const t = useTranslate()
  // Like New bot on WSL: only agents that run as the host is now, then the bot's own.
  const menu = useBotAgentMenu(bot.hostId, true, bot.agent, true)
  const reason = botSavedAgentUnavailable(bot.agent, menu.model, menu.disabledAgents)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const defaultModelHint = useBotSettingsModel(bot, worktreeId)
  const confirmAgentSwitch = useConfirmBotAgentSwitch()
  // The field keeps the bot's agent; this says under it why that agent can't run here as it is now.
  const unavailable =
    reason === 'off'
      ? t('components.native-chat.botCreateOffer.agentOff', 'Off in Agent settings')
      : reason
        ? chatUnavailableLabel(reason, t)
        : undefined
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
  return (
    <SettingsInsetGroup>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="min-w-0 text-[13px]">
          <div className="font-medium leading-[18px]">{t('settings.bots.agent', 'Agent')}</div>
          <p className="text-xs leading-4 text-muted-foreground">
            {t(
              'settings.bots.agentModelDescription',
              'Used for bot conversations and automations. Model and option changes apply to existing Home Chats on their next message.'
            )}
          </p>
        </div>
        <div>
          <BotAgentLaunchPicker
            model={menu.model}
            choices={menu.choices}
            value={{ agent: bot.agent, launch: bot.launch, permissionMode: bot.permissionMode }}
            worktreeId={worktreeId}
            defaultModelHint={defaultModelHint}
            withPermission={false}
            variant="switcher"
            retainAgent
            onChange={(setup) => void setAgentSetup(setup)}
          />
          {/* Mounted while empty, so a reason that arrives once the host answers is announced. */}
          <div role="status">
            {unavailable ? (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-status-warning-text">
                <TriangleAlert aria-hidden className="size-3 shrink-0" />
                {unavailable}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </SettingsInsetGroup>
  )
}

const LINK_SLOT = '{link}'

function renderWithLink(text: string, link: React.ReactNode): React.ReactNode {
  const parts = text.split(LINK_SLOT)
  if (parts.length !== 2) {
    return text
  }
  return (
    <>
      {parts[0]}
      {link}
      {parts[1]}
    </>
  )
}

/** The Permissions row value on the bot's settings root: pinned mode, else Default + resolved mode. */
export function useBotPermissionRowValue(bot: Bot, computer: string): React.ReactNode {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const hostName = useBotComputerLabel(bot.hostId) ?? computer
  const defaultPermission = useBotDefaultPermission(bot)
  if (chatAsksNoApprovals(bot.agent)) {
    return nativeChatPermissionModeLabel('full-access', t)
  }
  const support = agentChatPermissionModes(bot.agent)
  const pinned =
    support && bot.permissionMode
      ? savedChatPermissionMode(support, bot.permissionMode)
      : bot.permissionMode
  if (pinned) {
    return nativeChatPermissionModeLabel(pinned, t)
  }
  if (offline) {
    return botDefaultPermissionOfflineLabel(hostName, t)
  }
  if (defaultPermission.status !== 'ready') {
    return botDefaultPermissionUnknownLabel(t)
  }
  const label = botDefaultPermissionLabel(defaultPermission.choice, t)
  return (
    <span className="inline-flex items-center gap-1.5 align-top">
      <PermissionDefaultBadge label={botDefaultPermissionBadgeLabel(t)} size="sm" />
      <span className="sr-only"> </span>
      <span>{label}</span>
    </span>
  )
}

/** The bot's starting permission for new sessions; follows Settings → Agents unless pinned. */
export function BotPermissionSettings({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const offline = useBotHostOffline(bot.hostId)
  const hostLabel = useBotHostLabel(bot.hostId)
  const computerLabel = useBotComputerLabel(bot.hostId)
  const fallbackComputer = useBotComputerName(bot)
  const computer = computerLabel ?? fallbackComputer
  const defaultPermission = useBotDefaultPermission(bot, { readWhenPinned: true })
  const openAgents = openAgentSettingsAction(botTarget(bot), t).onClick
  const support = agentChatPermissionModes(bot.agent)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const saved =
    support && bot.permissionMode
      ? savedChatPermissionMode(support, bot.permissionMode)
      : bot.permissionMode
  // An agent that asks no approvals only ever runs with full access.
  const pinned: AgentChatPermissionMode | null = asksNoApprovals ? null : (saved ?? null)
  const modes: readonly AgentChatPermissionMode[] = asksNoApprovals
    ? ['full-access']
    : (support?.modes ?? AGENT_CHAT_PERMISSION_MODES)
  const defaultKnown = !asksNoApprovals && !offline && defaultPermission.status === 'ready'
  const defaultIsOwn = defaultKnown && defaultPermission.choice === 'own'
  const defaultMode =
    defaultKnown && defaultPermission.choice !== 'own' ? defaultPermission.choice : null
  const fellBackFrom = defaultKnown ? defaultPermission.fellBackFrom : null
  const rowDisabled = asksNoApprovals || controlsOff

  const defaultShort = botDefaultPermissionBadgeLabel(t)
  const defaultTooltip = (resolvedLabel: string): string =>
    botDefaultPermissionTooltip({
      agent: bot.agent,
      fellBackFrom,
      resolvedLabel,
      hostLabel,
      t
    })
  const agentsLink =
    controlsOff || offline ? (
      <span className="whitespace-nowrap">
        {t('settings.chat.permissionsAgentsLink', 'Settings → Agents')}
      </span>
    ) : (
      <button
        type="button"
        onClick={openAgents}
        className="whitespace-nowrap text-foreground underline decoration-ring underline-offset-2 hover:decoration-foreground"
      >
        {t('settings.chat.permissionsAgentsLink', 'Settings → Agents')}
      </button>
    )

  type ChoiceSpec = {
    key: string
    on: boolean
    icon: React.ReactNode
    title: string
    detail: string
    tooltip?: string
    select: () => void
  }
  const ownLabel = t('settings.agents.permissionOwnShort', 'Own settings')
  const choices: ChoiceSpec[] = [
    ...(defaultIsOwn
      ? [
          {
            key: 'own',
            on: pinned === null,
            icon: <Settings />,
            title: ownLabel,
            detail: t(
              'settings.bots.permissionOwnDescription',
              'Uses {{agent}}’s own permission settings',
              { agent: botAgentLabel(bot.agent) }
            ),
            tooltip: defaultTooltip(ownLabel),
            select: () => void update({ permissionMode: null })
          }
        ]
      : []),
    ...modes.map((mode) => {
      const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
      const isDefault = defaultMode === mode
      const checked = asksNoApprovals
        ? mode === 'full-access'
        : pinned
          ? pinned === mode
          : isDefault
      const title = nativeChatPermissionModeLabel(mode, t)
      return {
        key: mode,
        on: checked,
        icon: <Icon />,
        title,
        detail: nativeChatPermissionModeDescription(mode, bot.agent, t),
        tooltip: isDefault ? defaultTooltip(title) : undefined,
        select: () => void update({ permissionMode: mode })
      }
    })
  ]
  const activeIndex = Math.max(
    0,
    choices.findIndex((item) => item.on)
  )
  const moveRadio = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const delta =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0
    if (delta === 0 || choices.length <= 1) {
      return
    }
    event.preventDefault()
    const nextIndex = (index + delta + choices.length) % choices.length
    const group = event.currentTarget.closest('[role="radiogroup"]')
    const radios = group?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    radios?.[nextIndex]?.focus()
    choices[nextIndex]?.select()
  }

  const unreadableText = hostLabel
    ? t(
        'settings.bots.permissionHostUnreadableOnHost',
        'Default: can’t read {{host}} right now · From {{link}} on {{host}}',
        { host: hostLabel, link: LINK_SLOT }
      )
    : t(
        'settings.bots.permissionHostUnreadable',
        'Default: can’t read {{host}} right now · From {{link}}',
        { host: computer, link: LINK_SLOT }
      )
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {!asksNoApprovals && !defaultKnown ? (
        <p className="px-3 text-xs leading-[17px] text-muted-foreground">
          {renderWithLink(unreadableText, agentsLink)}
        </p>
      ) : null}
      <div role="radiogroup" aria-label={t('settings.bots.permissions', 'Permissions')}>
        <SettingsInsetGroup>
          {choices.map((item, index) => (
            <div
              key={item.key}
              data-inset-row=""
              data-row-icon=""
              className={cn(
                'flex min-h-11 w-full min-w-0 items-center gap-2.5 py-2 pr-2.5 pl-3 text-[13px] transition-colors',
                !rowDisabled ? 'has-[>[role="radio"]:hover]:bg-accent/60' : null
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={item.on}
                disabled={rowDisabled}
                tabIndex={rowDisabled ? -1 : index === activeIndex ? 0 : -1}
                onClick={item.select}
                onKeyDown={(event) => moveRadio(event, index)}
                className="-my-2 -ml-3 flex min-w-0 flex-1 items-center gap-2.5 self-stretch py-2 pl-3 text-left outline-none focus-visible:bg-accent/60 disabled:pointer-events-none"
              >
                <span className="flex w-4 shrink-0 self-start justify-center pt-px text-muted-foreground [&_svg]:size-4">
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium leading-[18px]">{item.title}</span>
                  <span className="block break-words text-xs leading-4 text-muted-foreground">
                    {item.detail}
                  </span>
                </span>
              </button>
              {item.tooltip ? (
                <PermissionDefaultBadge
                  label={defaultShort}
                  tooltip={item.tooltip}
                  size="md"
                  disabled={rowDisabled}
                  onClick={openAgents}
                />
              ) : null}
              <span className="flex w-4 shrink-0 justify-center">
                {item.on ? <Check aria-hidden className="size-4 text-foreground" /> : null}
              </span>
            </div>
          ))}
        </SettingsInsetGroup>
      </div>
      {!asksNoApprovals && pinned ? (
        <p className="flex flex-wrap items-baseline gap-x-1.5 px-3 text-xs leading-[17px] text-muted-foreground">
          <span>
            {t('settings.bots.permissionPinned', '{{name}} always starts in {{mode}}', {
              name: bot.name,
              mode: nativeChatPermissionModeLabel(pinned, t)
            })}
          </span>
          <span aria-hidden>·</span>
          <button
            type="button"
            disabled={controlsOff}
            onClick={() => void update({ permissionMode: null })}
            className="whitespace-nowrap text-foreground underline decoration-ring underline-offset-2 hover:decoration-foreground disabled:pointer-events-none"
          >
            {t('settings.bots.permissionReset', 'Reset to default')}
          </button>
        </p>
      ) : null}
      {asksNoApprovals ? null : (
        <p className="px-3 text-xs leading-[17px] text-muted-foreground">
          {t(
            'settings.bots.permissionsDescription',
            'Applies to new chats and existing Home Chats.',
            { name: bot.name }
          )}
        </p>
      )}
    </div>
  )
}
