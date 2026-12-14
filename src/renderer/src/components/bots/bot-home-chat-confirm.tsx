import { useCallback } from 'react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { DialogDescription } from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAppStore } from '@/store'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { BOTS_SETTINGS_SECTION_ID } from '../settings/bots/bot-settings-section-ids'

const MODEL_SLOT = '{model}'

function skipBotAgentSwitchConfirm(): void {
  const { updateSettings, openSettingsPage, openSettingsTarget } = useAppStore.getState()
  persistConfirmationSkipPreference({
    updates: { skipBotAgentSwitchConfirm: true },
    settingsSectionId: BOTS_SETTINGS_SECTION_ID,
    updateSettings,
    openSettingsPage,
    // The switch to ask again lives in Settings › Bots, not General.
    openSettingsTarget: () => openSettingsTarget({ pane: 'bots', repoId: null })
  })
}

function Section({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-[13px] text-foreground marker:text-muted-foreground">
        {children}
      </ul>
    </div>
  )
}

function SwitchDetails({
  agent,
  modelLabel
}: {
  agent: string
  modelLabel: string | undefined
}): React.JSX.Element {
  const label = structuredAgentLabel(agent)
  const [before, after] = translate(
    'bots.homeAgentSwitch.continuesOn',
    'This Home Chat continues on {model}, using this computer’s {{agent}} account',
    { agent: label }
  ).split(MODEL_SLOT)
  const model = (
    <span className="inline-flex items-center gap-1 align-[-2px] font-medium">
      {isTuiAgent(agent) ? <AgentVariantIcon agent={agent} size={13} /> : null}
      {modelLabel ?? label}
    </span>
  )
  return (
    <DialogDescription asChild>
      <div className="flex flex-col gap-3">
        <Section label={translate('bots.homeAgentSwitch.changes', 'Changes')}>
          <li>
            {before}
            {model}
            {after}
          </li>
          <li>
            {translate(
              'bots.homeAgentSwitch.default',
              'Becomes the bot’s default for automations, new Slack threads, Look around, Memory upkeep and new side chats'
            )}
          </li>
        </Section>
        <Section label={translate('bots.homeAgentSwitch.staysSame', 'Stays the same')}>
          <li>
            {translate(
              'bots.homeAgentSwitch.kept',
              'This conversation, memory, skills, tools and items'
            )}
          </li>
          <li>
            {translate(
              'bots.homeAgentSwitch.others',
              'Other chats and Slack threads keep their agent'
            )}
          </li>
        </Section>
      </div>
    </DialogDescription>
  )
}

/** The owner's Home Chat sets the bot's default agent, so switching its agent asks first. */
export function useConfirmBotHomeAgentSwitch(): (
  botName: string,
  agent: string,
  modelLabel?: string
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (botName, agent, modelLabel) => {
      if (useAppStore.getState().settings?.skipBotAgentSwitchConfirm) {
        return true
      }
      const label = structuredAgentLabel(agent)
      let dontAskAgain = false
      const confirmed = await confirm({
        title: translate('bots.homeAgentSwitch.title', 'Switch {{name}} to {{agent}}?', {
          name: botName,
          agent: label
        }),
        details: <SwitchDetails agent={agent} modelLabel={modelLabel} />,
        confirmLabel: translate('bots.homeAgentSwitch.action', 'Switch to {{agent}}', {
          agent: label
        }),
        dontAskAgain: {
          onConfirmed: () => {
            dontAskAgain = true
          }
        },
        // The composer's agent picker can stay open under it.
        aboveMenus: true
      })
      if (confirmed && dontAskAgain) {
        skipBotAgentSwitchConfirm()
      }
      return confirmed
    },
    [confirm]
  )
}
