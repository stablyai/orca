import {
  CUSTOM_AGENT_ID,
  listCommitMessageAgentCapabilities
} from '../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { PerforceSettings } from '../../../../shared/perforce/perforce-settings'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { SettingsRow } from './form-controls/SettingsFormControls'
import { CommitInput, InstructionsField } from './perforce-settings-inputs'

const DEFAULT_CHOICE = '__default__'

export function PerforceAiAgentFields({
  perforce,
  update
}: {
  perforce: PerforceSettings
  update: (patch: Partial<PerforceSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const agents = listCommitMessageAgentCapabilities('commitMessage')
  const agent = agents.find((candidate) => candidate.id === perforce.aiAgentId)
  const isCustom = perforce.aiAgentId === CUSTOM_AGENT_ID
  const model = agent?.models.find((candidate) => candidate.id === perforce.aiModel)
  const choose = (value: string): string => (value === DEFAULT_CHOICE ? '' : value)

  return (
    <div className="space-y-1 border-l border-border/50 pl-4">
      <SettingsRow
        label={t('perforce.settings.ai.agent', 'Agent')}
        description={t(
          'perforce.settings.ai.agentDescription',
          'Runs independently of the Git commit-message agent.'
        )}
        control={
          <Select
            value={perforce.aiAgentId || DEFAULT_CHOICE}
            onValueChange={(value) =>
              update({ aiAgentId: choose(value), aiModel: '', aiThinkingLevel: '' })
            }
          >
            <SelectTrigger aria-label={t('perforce.settings.ai.agent', 'Agent')} className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_CHOICE}>
                {t('perforce.settings.ai.defaultAgent', 'App default agent')}
              </SelectItem>
              {agents.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.label}
                </SelectItem>
              ))}
              <SelectItem value={CUSTOM_AGENT_ID}>
                {t('perforce.settings.ai.customCommand', 'Custom command')}
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {agent && agent.modelSource === 'static' && agent.models.length > 0 ? (
        <SettingsRow
          label={t('perforce.settings.ai.model', 'Model')}
          control={
            <Select
              value={perforce.aiModel || DEFAULT_CHOICE}
              onValueChange={(value) => update({ aiModel: choose(value), aiThinkingLevel: '' })}
            >
              <SelectTrigger aria-label={t('perforce.settings.ai.model', 'Model')} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_CHOICE}>
                  {t('perforce.settings.ai.defaultModel', 'Default model')}
                </SelectItem>
                {agent.models.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
      {agent && agent.modelSource === 'dynamic' ? (
        <SettingsRow
          label={t('perforce.settings.ai.model', 'Model')}
          description={t(
            'perforce.settings.ai.modelDescription',
            'Model id passed to the agent. Leave empty for its default.'
          )}
          control={
            <CommitInput
              value={perforce.aiModel}
              ariaLabel={t('perforce.settings.ai.model', 'Model')}
              placeholder={agent.defaultModelId}
              className="w-56"
              onCommit={(aiModel) => update({ aiModel, aiThinkingLevel: '' })}
            />
          }
        />
      ) : null}
      {model?.thinkingLevels?.length ? (
        <SettingsRow
          label={t('perforce.settings.ai.thinking', 'Thinking level')}
          control={
            <Select
              value={perforce.aiThinkingLevel || DEFAULT_CHOICE}
              onValueChange={(value) => update({ aiThinkingLevel: choose(value) })}
            >
              <SelectTrigger
                aria-label={t('perforce.settings.ai.thinking', 'Thinking level')}
                className="w-56"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_CHOICE}>
                  {t('perforce.settings.ai.defaultThinking', 'Default')}
                </SelectItem>
                {model.thinkingLevels.map((level) => (
                  <SelectItem key={level.id} value={level.id}>
                    {level.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
      {isCustom ? (
        <SettingsRow
          label={t('perforce.settings.ai.command', 'Command')}
          description={t(
            'perforce.settings.ai.commandDescription',
            'Shell command that reads the prompt and prints the description.'
          )}
          control={
            <CommitInput
              value={perforce.aiCustomCommand}
              ariaLabel={t('perforce.settings.ai.command', 'Command')}
              className="w-72"
              onCommit={(aiCustomCommand) => update({ aiCustomCommand })}
            />
          }
        />
      ) : null}
      <SettingsRow
        label={t('perforce.settings.ai.args', 'Extra CLI arguments')}
        control={
          <CommitInput
            value={perforce.aiAgentArgs}
            ariaLabel={t('perforce.settings.ai.args', 'Extra CLI arguments')}
            className="w-72"
            onCommit={(aiAgentArgs) => update({ aiAgentArgs })}
          />
        }
      />
      <InstructionsField
        value={perforce.aiInstructions}
        onCommit={(aiInstructions) => update({ aiInstructions })}
      />
    </div>
  )
}
