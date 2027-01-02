// A bot automation's agent: the bot's, or its own agent and model for runs in a new conversation.
import { Collapse } from '@/components/ui/collapse'
import { BotAgentLaunchPicker } from '@/components/bots/chats/BotAgentLaunchPicker'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { useBotAgentMenu } from '@/components/bots/settings-view/use-bot-agent-choices'
import { launchModelLabel } from '@/components/agent/agent-launch-model-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { HostStructuredAgentsStatuses } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import { botAutomationSetup } from '#shared/bots/settings/bot-agent-setup'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'

/** "Claude Code · Opus 5.5": what the bot's own setup runs. */
function botSetupDetail(
  bot: Pick<Bot, 'agent' | 'launch' | 'hostId'>,
  statuses?: HostStructuredAgentsStatuses
): string {
  const model = launchModelLabel(bot.agent, bot.launch?.model)
  return [botAgentLabel(bot.agent, bot.hostId, statuses), model].filter(Boolean).join(' · ')
}

export function AutomationBotAgentField({
  target,
  bot,
  onChange
}: {
  target: AutomationBotTarget
  bot: Pick<Bot, 'name' | 'agent' | 'launch' | 'hostId' | 'folderWorkspaceId'>
  onChange: (target: AutomationBotTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fallbackId = useId()
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const setup = botAutomationSetup(target, bot)
  const menu = useBotAgentMenu(bot.hostId, true, setup.agent)
  const setupDetail = recomputeOn([revision, statuses], () => botSetupDetail(bot, statuses))
  // A run in a chat continues that chat, whichever agent it is on.
  const inChat = target.runsIn !== 'new'
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={t('automations.botTarget.agent', 'Agent')}
    >
      <div className="flex flex-col">
        <BotAgentLaunchPicker
          model={menu.model}
          choices={menu.choices}
          value={{ agent: setup.agent, ...(setup.launch ? { launch: setup.launch } : {}) }}
          worktreeId={folderWorkspaceKey(bot.folderWorkspaceId)}
          withPermission={false}
          disabled={inChat}
          inherit={
            inChat
              ? {
                  label: t('automations.botTarget.agentInChat', "This chat's agent"),
                  chosen: true,
                  onChoose: () => {}
                }
              : {
                  label: t('automations.botTarget.agentSameAsBot', 'Same as {{name}}', {
                    name: bot.name
                  }),
                  detail: setupDetail,
                  agent: bot.agent,
                  chosen: !setup.own,
                  onChoose: () => {
                    const { agentSetup: _dropped, useBotFallback: _off, ...rest } = target
                    onChange(rest)
                  }
                }
          }
          onChange={({ agent, launch }) => {
            // A first own agent starts with the fallback off, whatever an earlier one had.
            const { useBotFallback, ...rest } = target
            onChange({
              ...rest,
              ...(setup.own && useBotFallback ? { useBotFallback } : {}),
              agentSetup: { agent, ...(launch ? { launch } : {}) }
            })
          }}
        />
        <Collapse open={inChat}>
          <p className="pt-1.5 text-xs text-muted-foreground">
            {t(
              'automations.botTarget.agentInChatHelp',
              "A run in a chat continues on that chat's agent."
            )}
          </p>
        </Collapse>
        {!inChat && setup.own ? (
          <div className="flex items-start justify-between gap-3 pt-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <label htmlFor={fallbackId} className="text-sm">
                {t('automations.botTarget.useBotFallback', "Use {{name}}'s fallback agents", {
                  name: bot.name
                })}
              </label>
              <p className="text-xs text-muted-foreground">
                {t(
                  'automations.botTarget.useBotFallbackHelp',
                  'When this agent hits a usage limit, the run moves on to the next one.'
                )}
              </p>
            </div>
            <Switch
              id={fallbackId}
              checked={target.useBotFallback === true}
              onCheckedChange={(on) => {
                const { useBotFallback: _off, ...rest } = target
                onChange(on ? { ...rest, useBotFallback: true } : rest)
              }}
            />
          </div>
        ) : null}
      </div>
    </Field>
  )
}
