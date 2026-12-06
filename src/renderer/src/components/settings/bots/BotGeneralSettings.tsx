// A bot's general settings, one subpage each: its agent and model, and its permissions.
import { useEffect, useState } from 'react'
import { AlertCircle, Check } from 'lucide-react'
import { toast } from 'sonner'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { openBotChat } from '@/lib/bot-catalog'
import { botTarget } from '@/lib/bot-hosts'
import { callAntigravityAccounts } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import type { AntigravityAccountSummary } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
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
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BOT_ANTIGRAVITY_ACCOUNT_PIN_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBotSettingsModel } from './use-bot-settings-model'

const FOLLOW_HOST_ACCOUNT_VALUE = '__host__'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

async function saveBotAntigravityPin(
  update: Update,
  nextAccountId: string | null,
  onDone: () => void,
  onError: (message: string) => void
): Promise<void> {
  try {
    await update({ antigravityAccountId: nextAccountId })
  } catch (error) {
    onError(botErrorMessage(error))
  } finally {
    onDone()
  }
}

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
  return (
    <div className="space-y-4">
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
      {bot.agent === 'antigravity' ? (
        <BotAntigravityAccountPinGroup bot={bot} update={update} />
      ) : null}
    </div>
  )
}

function BotAntigravityAccountPinGroup({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element | null {
  const t = useTranslate()
  const isLocalHost = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const remoteCanPin = useRuntimeEnvironmentCapability(
    isLocalHost ? null : bot.hostId,
    BOT_ANTIGRAVITY_ACCOUNT_PIN_RUNTIME_CAPABILITY
  )
  const supported = isLocalHost || remoteCanPin
  const [accounts, setAccounts] = useState<AntigravityAccountSummary[] | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!supported) {
      return
    }
    let cancelled = false
    void callAntigravityAccounts(botTarget(bot), { runtime: 'host' }, 'List').then(
      (state) => {
        if (!cancelled) {
          setAccounts(state.accounts)
        }
      },
      () => {
        if (!cancelled) {
          setAccounts([])
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [supported, bot])

  if (!supported) {
    return null
  }

  const savedFallback = t('accounts.antigravity.saved', 'Saved Google account')
  const pinnedId = bot.antigravityAccountId ?? null
  const pinnedMissing =
    pinnedId !== null && accounts !== null && !accounts.some((account) => account.id === pinnedId)
  const selectValue = pinnedId && !pinnedMissing ? pinnedId : FOLLOW_HOST_ACCOUNT_VALUE

  const handleSelect = async (value: string): Promise<void> => {
    const nextAccountId = value === FOLLOW_HOST_ACCOUNT_VALUE ? null : value
    if (nextAccountId === pinnedId) {
      return
    }
    setSaving(true)
    await saveBotAntigravityPin(
      update,
      nextAccountId,
      () => setSaving(false),
      (message) => toast.error(message)
    )
  }

  return (
    <SettingsInsetGroup
      foot={t(
        'settings.bots.antigravityAccountDescription',
        "Pins this bot's chats and background runs to one isolated Antigravity account and its proxy, separate from other bots and the host account."
      )}
    >
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 text-[13px]">
            <div className="font-medium leading-[18px]">
              {t('settings.bots.antigravityAccount', 'Antigravity account')}
            </div>
          </div>
          <Select
            value={selectValue}
            disabled={saving || accounts === null}
            onValueChange={(value) => void handleSelect(value)}
          >
            <SelectTrigger size="xs" className="min-w-44 max-w-64">
              <SelectValue
                placeholder={t('settings.bots.antigravityFollowHost', 'Follow host account')}
              />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value={FOLLOW_HOST_ACCOUNT_VALUE}>
                {t('settings.bots.antigravityFollowHost', 'Follow host account')}
              </SelectItem>
              {(accounts ?? []).map((account) => {
                const label = getOptionalEmailAccountPrimaryLabel(account, savedFallback)
                return (
                  <SelectItem key={account.id} value={account.id}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate">{label}</span>
                      {account.proxyInvalid ? (
                        <span className="shrink-0 text-2xs text-destructive">
                          {t('accounts.antigravity.invalidProxy', 'Invalid proxy')}
                        </span>
                      ) : account.proxyDisplay ? (
                        <span className="truncate font-mono text-2xs text-muted-foreground">
                          {account.proxyDisplay}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                )
              })}
            </SelectContent>
          </Select>
        </div>
        {pinnedMissing ? (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="size-3.5 shrink-0" />
            <span>
              {t(
                'settings.bots.antigravityPinnedMissing',
                'Pinned account is no longer saved. Pick another account or follow the host account.'
              )}
            </span>
          </p>
        ) : null}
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
