import { useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { setSourceControlActionDefault } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  DEFAULT_DICTATION_CORRECTION_WORD,
  MAX_DICTATION_CLEANUP_TIMEOUT_SECONDS,
  MIN_DICTATION_CLEANUP_TIMEOUT_SECONDS,
  dictationCleanupTimeoutSeconds,
  dictationCleanupUsesCustomCommand,
  dictationCorrectionWord,
  isDictationCleanupOn,
  resolveDictationCleanupAgent
} from '../../../../../shared/speech/dictation/dictation-cleanup'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { Input } from '../../ui/input'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { CustomAgentCommandField } from '../source-control/CustomAgentCommandField'
import { SourceControlTextActionAgentPicker } from '../source-control/text-actions/SourceControlTextActionAgentPicker'
import { replayGlobalTextModelEdits } from '../source-control/text-actions/source-control-text-action-model-replay'
import { VoiceCleanupConsentDialog } from './VoiceCleanupConsentDialog'
import { VoiceCleanupInstructionsSetting } from './VoiceCleanupInstructionsSetting'
import {
  dictationCleanupActionAgentId,
  planVoiceCleanupAgentChange
} from './voice-cleanup-agent-change'

const DEFAULT_AGENT_VALUE = '__default_agent__'

type VoiceCleanupSettingsProps = {
  settings: GlobalSettings
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void | Promise<void>
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
}

function agentDisplayName(agentId: string, customLabel: string): string {
  return agentId === CUSTOM_AGENT_ID || !isTuiAgent(agentId) ? customLabel : getAgentLabel(agentId)
}

/** AI cleanup of dictated text: off by default, and asks before text first goes to an agent. */
export function VoiceCleanupSettings({
  settings,
  voiceSettings,
  onUpdateVoiceSettings,
  writeSourceControlAiSettings
}: VoiceCleanupSettingsProps): React.JSX.Element {
  const t = useTranslate()
  const correctionLabelId = useId()
  const timeoutLabelId = useId()
  const customCommandId = useId()
  const agentErrorId = useId()
  const config = useMemo(
    () => normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi),
    [settings.sourceControlAi, settings.commitMessageAi]
  )
  // Turning cleanup on, or picking an agent text hasn't gone to yet, waits for the user's OK.
  const [pending, setPending] = useState<{
    agentId: string
    selection: string | null
  } | null>(null)
  const [correctionDraft, setCorrectionDraft] = useState<string | null>(null)
  const [timeoutDraft, setTimeoutDraft] = useState<string | null>(null)
  const customLabel = t(
    'auto.components.settings.SourceControlAiActionRecipeDefaults.0740d30915',
    'Custom command'
  )
  const on = isDictationCleanupOn(settings)
  const agentId = resolveDictationCleanupAgent(settings)
  const [attemptedEnable, setAttemptedEnable] = useState(false)
  const selectionStatus = useStatusAnnouncement(4000, 'block text-xs text-destructive')
  const agentLabel = agentId ? agentDisplayName(agentId, customLabel) : ''
  const recipe = config.actions?.dictationCleanup
  const selectedAgent = recipe?.agentId ?? null
  const [editingCustomCommand, setEditingCustomCommand] = useState(false)
  // With no usable agent the picker shows while off, so one can be chosen before turning it on.
  // Editing keeps it open, so typing the first character of the Custom command doesn't hide it.
  const showAgent = on || !agentId || editingCustomCommand
  const showCustomCommand = showAgent && dictationCleanupUsesCustomCommand(settings)
  const saveFailed = (): void => {
    toast.error(t('components.settings.voice.cleanup.saveFailed', 'Could not save AI cleanup.'))
  }

  const writeAgent = (selection: string | null): Promise<void> =>
    writeSourceControlAiSettings((current) => ({
      actions: setSourceControlActionDefault(current.actions, 'dictationCleanup', {
        agentId: dictationCleanupActionAgentId(selection)
      })
    }))

  const pickAgent = (value: string): void => {
    const selection = value === DEFAULT_AGENT_VALUE ? null : value
    const plan = planVoiceCleanupAgentChange({ settings, voiceSettings, selection })
    if (plan.kind === 'unavailable') {
      selectionStatus.announce(
        t(
          'components.settings.voice.cleanup.defaultUnavailable',
          'The default agent is unavailable. Your selection is unchanged.'
        )
      )
      return
    }
    selectionStatus.clear()
    setAttemptedEnable(false)
    if (plan.kind === 'confirm') {
      setPending({ agentId: plan.agentId, selection })
      return
    }
    void writeAgent(selection).catch(saveFailed)
  }

  const toggle = (): void => {
    selectionStatus.clear()
    setAttemptedEnable(!agentId)
    if (on) {
      onUpdateVoiceSettings({ aiCleanup: false })
    } else if (agentId && voiceSettings.aiCleanupConsentAgent === agentId) {
      onUpdateVoiceSettings({ aiCleanup: true })
    } else if (agentId) {
      setPending({ agentId, selection: selectedAgent })
    }
  }

  const confirm = async (): Promise<void> => {
    if (!pending) {
      return
    }
    setPending(null)
    if (pending.selection !== selectedAgent) {
      await writeAgent(pending.selection)
    }
    onUpdateVoiceSettings({ aiCleanup: true, aiCleanupConsentAgent: pending.agentId })
  }

  const saveCorrectionWord = async (): Promise<void> => {
    if (correctionDraft !== null) {
      setCorrectionDraft(null)
      await onUpdateVoiceSettings({ dictationCorrectionWord: correctionDraft.trim() })
    }
  }
  useSaveBeforeWindowClose(correctionDraft, saveCorrectionWord)

  const savedTimeoutSeconds = dictationCleanupTimeoutSeconds(voiceSettings)
  const saveTimeout = async (): Promise<void> => {
    if (timeoutDraft === null) {
      return
    }
    const parsed = timeoutDraft.trim() === '' ? Number.NaN : Number(timeoutDraft)
    const next = !Number.isFinite(parsed)
      ? savedTimeoutSeconds
      : dictationCleanupTimeoutSeconds({ aiCleanupTimeoutSeconds: parsed })
    setTimeoutDraft(null)
    if (next !== savedTimeoutSeconds) {
      await onUpdateVoiceSettings({ aiCleanupTimeoutSeconds: next })
    }
  }
  useSaveBeforeWindowClose(timeoutDraft, saveTimeout)

  const missingCommand = showCustomCommand && !config.customAgentCommand.trim()
  const showError = attemptedEnable && !agentId

  return (
    <>
      <SettingsGroup title={t('components.settings.voice.cleanup.title', 'Cleanup')}>
        <SettingsSwitchRow
          label={t('components.settings.voice.cleanup.label', 'AI cleanup')}
          description={
            <>
              {t(
                'components.settings.voice.cleanup.description',
                'Send text, never audio, to {{agent}} to fix punctuation, numbers and spoken corrections.',
                {
                  agent: agentLabel || t('components.settings.voice.cleanup.anAgent', 'an AI agent')
                }
              )}
              {showError ? (
                <span id={agentErrorId} role="alert" className="mt-1 block text-destructive">
                  {missingCommand
                    ? t(
                        'components.settings.voice.cleanup.missingCommand',
                        'Enter a custom command or choose another agent.'
                      )
                    : t(
                        'components.settings.voice.cleanup.noAgent',
                        'Choose an available agent below.'
                      )}
                </span>
              ) : null}
            </>
          }
          checked={on}
          onChange={toggle}
        />
        {showAgent ? (
          <SettingsRow
            label={t('components.settings.voice.cleanup.agent', 'Agent and model')}
            note={selectionStatus.statusRegion}
            description={t(
              'components.settings.voice.cleanup.agentDescription',
              'Runs on this computer. A small, fast model keeps the wait short.'
            )}
            control={
              <div className="w-[220px]">
                <SourceControlTextActionAgentPicker
                  actionId="dictationCleanup"
                  // An unset pick shows the agent cleanup really runs: Source Control AI's.
                  agent={selectedAgent ?? agentId}
                  source={config}
                  draft={{
                    commandInputTemplate: recipe?.commandInputTemplate ?? '{basePrompt}',
                    agentArgs: recipe?.agentArgs ?? '',
                    modelChoice: config.modelOverridesByOperation?.dictationCleanup
                  }}
                  onAgentChange={pickAgent}
                  onChange={(_choice, _agentArgs, edits) => {
                    if (!edits?.length) {
                      return
                    }
                    void writeSourceControlAiSettings((current) => ({
                      modelOverridesByOperation: {
                        ...current.modelOverridesByOperation,
                        dictationCleanup: replayGlobalTextModelEdits(
                          current,
                          'dictationCleanup',
                          edits
                        )
                      }
                    })).catch(saveFailed)
                  }}
                  writeSourceControlAiSettings={writeSourceControlAiSettings}
                />
              </div>
            }
          />
        ) : null}
        {showCustomCommand ? (
          <div data-settings-row="" className="py-3">
            <CustomAgentCommandField
              id={customCommandId}
              errorId={showError && missingCommand ? agentErrorId : undefined}
              value={config.customAgentCommand}
              onChange={(customAgentCommand) => {
                setEditingCustomCommand(true)
                void writeSourceControlAiSettings({ customAgentCommand }).catch(saveFailed)
              }}
              description={t(
                'settings.chat.names.customCommandDescription',
                'Shared by Custom command recipes. Pass input with {prompt} or omit it to use stdin.'
              )}
            />
          </div>
        ) : null}
        {on ? (
          <>
            <SettingsRow
              label={t('components.settings.voice.cleanup.correctionWord', 'Correction word')}
              labelId={correctionLabelId}
              description={t(
                'components.settings.voice.cleanup.correctionWordDescription',
                'Say it to take back what you just said: “at four, {{word}}, at five”.',
                {
                  word: dictationCorrectionWord(voiceSettings) || DEFAULT_DICTATION_CORRECTION_WORD
                }
              )}
              control={
                <Input
                  aria-labelledby={correctionLabelId}
                  className="h-8 w-40"
                  value={correctionDraft ?? dictationCorrectionWord(voiceSettings)}
                  placeholder={t('components.settings.voice.cleanup.correctionWordOff', 'None')}
                  onChange={(event) => setCorrectionDraft(event.target.value)}
                  onBlur={() => void saveCorrectionWord()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      void saveCorrectionWord()
                    }
                  }}
                />
              }
            />
            <SettingsRow
              label={t('components.settings.voice.cleanup.timeout', 'Timeout')}
              labelId={timeoutLabelId}
              description={t(
                'components.settings.voice.cleanup.timeoutDescription',
                'Seconds cleanup may run, from {{min}} to {{max}}. After that the text is inserted as heard.',
                {
                  min: MIN_DICTATION_CLEANUP_TIMEOUT_SECONDS,
                  max: MAX_DICTATION_CLEANUP_TIMEOUT_SECONDS
                }
              )}
              control={
                <div className="flex items-center gap-2">
                  <Input
                    aria-labelledby={timeoutLabelId}
                    className="h-8 w-20"
                    inputMode="numeric"
                    value={timeoutDraft ?? String(savedTimeoutSeconds)}
                    onChange={(event) => setTimeoutDraft(event.target.value)}
                    onBlur={saveTimeout}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        saveTimeout()
                      }
                    }}
                  />
                  <span className="text-sm text-muted-foreground">
                    {t('components.settings.voice.cleanup.timeoutUnit', 'seconds')}
                  </span>
                </div>
              }
            />
            <VoiceCleanupInstructionsSetting
              instructions={voiceSettings.aiCleanupInstructions}
              onSave={(aiCleanupInstructions) => onUpdateVoiceSettings({ aiCleanupInstructions })}
            />
          </>
        ) : null}
      </SettingsGroup>
      <VoiceCleanupConsentDialog
        request={
          pending
            ? {
                agentId: pending.agentId,
                agentLabel: agentDisplayName(pending.agentId, customLabel),
                commandOverridden: Object.entries(settings.agentCmdOverrides ?? {}).some(
                  ([id, command]) => id === pending.agentId && Boolean(command?.trim())
                )
              }
            : null
        }
        onCancel={() => setPending(null)}
        onConfirm={() => void confirm().catch(saveFailed)}
      />
    </>
  )
}
