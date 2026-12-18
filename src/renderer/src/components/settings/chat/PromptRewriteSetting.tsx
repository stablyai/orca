import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  promptRewriteSettingsFromSourceControlAi,
  resolvePromptRewriteSourceControlAi
} from '../../../../../shared/native-chat/input/composer/prompt-rewrite-settings'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { CustomAgentCommandField } from '../source-control/CustomAgentCommandField'
import { SourceControlActionRecipeRow } from '../source-control/SourceControlActionRecipeRow'
import { useGlobalTextActionRecipeDraft } from '../source-control/use-global-text-action-recipe-draft'
import { getPromptRewriteEntry } from './prompt-rewrite-search'

export function PromptRewriteSetting(props: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
  onDirtyChange: (dirty: boolean) => void
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const entry = getPromptRewriteEntry()
  const editorSettings = {
    ...props.settings,
    sourceControlAi: resolvePromptRewriteSourceControlAi(props.settings)
  }
  const writePromptRewriteSettings = async (patch: SourceControlAiSettingsPatch): Promise<void> => {
    const current = resolvePromptRewriteSourceControlAi(props.settings)
    const next = typeof patch === 'function' ? patch(current) : patch
    const merged = {
      ...promptRewriteSettingsFromSourceControlAi(current),
      ...(next.actions?.promptRewrite
        ? {
            agentId: next.actions.promptRewrite.agentId,
            commandInputTemplate: next.actions.promptRewrite.commandInputTemplate,
            agentArgs: next.actions.promptRewrite.agentArgs
          }
        : {}),
      ...(next.customAgentCommand !== undefined
        ? { customAgentCommand: next.customAgentCommand }
        : {}),
      ...(next.modelOverridesByOperation?.promptRewrite
        ? { modelChoice: next.modelOverridesByOperation.promptRewrite }
        : {})
    }
    await props.updateSettings({ nativeChatPromptRewrite: merged })
  }
  const { clearDirtyOnUnmount, ...editor } = useGlobalTextActionRecipeDraft({
    settings: editorSettings,
    actionId: 'promptRewrite',
    writeSourceControlAiSettings: writePromptRewriteSettings,
    onDirtyChange: props.onDirtyChange,
    onSaveError: () =>
      toast.error(t('settings.chat.rewrite.saveFailed', 'Could not save prompt settings.'))
  })
  if (!props.forceVisible && !editor.dirty && !matchesSettingsSearch(query, [entry])) {
    return null
  }
  const { value, updateDraft } = editor
  return (
    <SettingsGroup id={entry.targetSectionId} title={entry.title}>
      <span ref={clearDirtyOnUnmount} />
      {editor.recipe?.agentId === 'custom' || editor.customCommandDirty ? (
        <CustomAgentCommandField
          id="rewrite-custom-command"
          value={editor.customCommand}
          onChange={editor.updateCustomCommandDraft}
          description={t(
            'settings.chat.rewrite.custom',
            'Shared custom command. Only use a command you trust with your drafts.'
          )}
        />
      ) : null}
      <SourceControlActionRecipeRow
        actionId="promptRewrite"
        source={editor.config}
        writeSourceControlAiSettings={writePromptRewriteSettings}
        selectedAgent={editor.recipe?.agentId ?? null}
        defaultAgentLabel={t('settings.chat.rewrite.off', 'Off')}
        draftValue={value}
        baseValue={editor.persisted}
        hasUnsavedChanges={editor.dirty}
        isSavingTemplate={editor.isSaving}
        onAgentChange={(_id, selected) => void editor.saveAgent(selected)}
        onTextModelChoiceChange={(_id, modelChoice, agentArgs, modelEdits) =>
          updateDraft({ ...value, modelChoice, agentArgs, modelEdits })
        }
        onTemplateChange={(_id, commandInputTemplate) =>
          updateDraft({ ...value, commandInputTemplate })
        }
        onAgentArgsChange={(_id, agentArgs) => updateDraft({ ...value, agentArgs })}
        onAppendVariable={(_id, variable) => editor.appendVariable(variable)}
        onDiscard={editor.discard}
        onSave={() => void editor.save()}
      />
    </SettingsGroup>
  )
}
