import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import {
  getGeneralEditorSettingKeywords,
  getKeepSentReviewNotesEntry
} from './general-editor-search'
import type React from 'react'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { CollapseUnchangedRegionsSetting } from './CollapseUnchangedRegionsSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { RichMarkdownSpellcheckSetting } from './RichMarkdownSpellcheckSetting'
import { MarkdownDefaultViewSetting } from './MarkdownDefaultViewSetting'
import { DiffFileEncodingSettings } from './DiffFileEncodingSettings'
import { DiffShowWhitespaceSetting } from './DiffShowWhitespaceSetting'
import { EditorAmbiguousCharactersSetting } from './EditorAmbiguousCharactersSetting'
import { EditorWordWrapSetting } from './EditorWordWrapSetting'
import { EditorKeybindingsSetting } from './EditorKeybindingsSetting'
import { EditorJsonSchemasSetting } from './EditorJsonSchemasSetting'
import { EditorFontFamilySetting } from './EditorFontFamilySetting'
import { EditorFormatOnSaveSetting } from './EditorFormatOnSaveSetting'
import { EditorInsertFinalNewlineSetting } from './EditorInsertFinalNewlineSetting'
import { EditorEndOfLineSetting } from './EditorEndOfLineSetting'
import { EditorTypographySettings } from './EditorTypographySettings'
import { AutoSaveDelaySetting } from './AutoSaveDelaySetting'
import { DiffDefaultViewSetting } from './DiffDefaultViewSetting'
import { DiffFileTreeSetting } from './DiffFileTreeSetting'
import { DiffWordWrapSetting } from './DiffWordWrapSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

type GeneralEditorSettingsSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  fontSuggestions: string[]
  onRequestFontSuggestions?: () => void
}

export function GeneralEditorSettingsSection({
  settings,
  updateSettings,
  fontSuggestions,
  onRequestFontSuggestions
}: GeneralEditorSettingsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const retention = getKeepSentReviewNotesEntry()
  return (
    <div
      id="general-editor-settings"
      data-settings-section="general-editor-settings"
      className="space-y-6"
    >
      <SettingsGroup title={t('settings.general.editorGroups.saving', 'Saving')}>
        <EditorFormatOnSaveSetting settings={settings} updateSettings={updateSettings} />
        <EditorInsertFinalNewlineSetting settings={settings} updateSettings={updateSettings} />
        <EditorEndOfLineSetting settings={settings} updateSettings={updateSettings} />
        <AutoSaveDelaySetting settings={settings} updateSettings={updateSettings} />
      </SettingsGroup>
      <SettingsGroup title={t('settings.general.editorGroups.editor', 'Editor')}>
        <EditorFontFamilySetting
          settings={settings}
          updateSettings={updateSettings}
          fontSuggestions={fontSuggestions}
          onRequestFontSuggestions={onRequestFontSuggestions}
        />
        <EditorTypographySettings settings={settings} updateSettings={updateSettings} />
        <EditorKeybindingsSetting settings={settings} updateSettings={updateSettings} />
        <EditorAmbiguousCharactersSetting settings={settings} updateSettings={updateSettings} />
        <EditorWordWrapSetting settings={settings} updateSettings={updateSettings} />
        <EditorJsonSchemasSetting settings={settings} updateSettings={updateSettings} />
        <SearchableSetting
          id={GENERAL_SETTING_ANCHORS.minimap}
          title={t('auto.components.settings.GeneralEditorSettingsSection.6690b1ffb9', 'Minimap')}
          description={t(
            'auto.components.settings.GeneralEditorSettingsSection.51161d1647',
            'Show the minimap overview when editing a file.'
          )}
          keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.minimap)}
        >
          <SettingsSwitchRow
            label={t('auto.components.settings.GeneralEditorSettingsSection.6690b1ffb9', 'Minimap')}
            description={t(
              'auto.components.settings.GeneralEditorSettingsSection.51161d1647',
              'Show the minimap overview when editing a file.'
            )}
            checked={settings.editorMinimapEnabled}
            onChange={() =>
              updateSettings({ editorMinimapEnabled: !settings.editorMinimapEnabled })
            }
          />
        </SearchableSetting>
        <SearchableSetting
          id={GENERAL_SETTING_ANCHORS.inlineBlame}
          title={t('settings.general.inlineBlameTitle', 'Inline Git blame')}
          description={t(
            'settings.general.inlineBlameDescription',
            'Show who last changed the cursor line, and when, at the end of the line.'
          )}
          keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.inlineBlame)}
        >
          <SettingsSwitchRow
            label={t('settings.general.inlineBlameTitle', 'Inline Git blame')}
            description={t(
              'settings.general.inlineBlameDescription',
              'Show who last changed the cursor line, and when, at the end of the line.'
            )}
            checked={settings.editorInlineBlame}
            onChange={() => updateSettings({ editorInlineBlame: !settings.editorInlineBlame })}
          />
        </SearchableSetting>
      </SettingsGroup>
      <SettingsGroup title={t('settings.general.editorGroups.diffs', 'Diffs')}>
        <DiffDefaultViewSetting settings={settings} updateSettings={updateSettings} />
        <DiffFileEncodingSettings settings={settings} updateSettings={updateSettings} />
        <DiffShowWhitespaceSetting settings={settings} updateSettings={updateSettings} />
        <CollapseUnchangedRegionsSetting settings={settings} updateSettings={updateSettings} />
        <DiffWordWrapSetting settings={settings} updateSettings={updateSettings} />
        <DiffFileTreeSetting settings={settings} updateSettings={updateSettings} />
        <SearchableSetting id={GENERAL_SETTING_ANCHORS.keepSentReviewNotes} {...retention}>
          <SettingsSwitchRow
            label={retention.title}
            description={retention.description}
            checked={settings.keepSentReviewNotes === true}
            onChange={(checked) => updateSettings({ keepSentReviewNotes: checked })}
          />
        </SearchableSetting>
      </SettingsGroup>
      <SettingsGroup title={t('settings.general.editorGroups.markdown', 'Markdown')}>
        <MarkdownDefaultViewSetting settings={settings} />
        <RichMarkdownSpellcheckSetting settings={settings} updateSettings={updateSettings} />
        <SearchableSetting
          id={GENERAL_SETTING_ANCHORS.reviewNotes}
          title={t(
            'auto.components.settings.GeneralEditorSettingsSection.8b3f8e6b83',
            'Markdown review notes'
          )}
          description={t(
            'auto.components.settings.GeneralEditorSettingsSection.5f02e6fb21',
            'Show local markdown review note controls in markdown files.'
          )}
          keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.reviewNotes)}
        >
          <SettingsSwitchRow
            label={t(
              'auto.components.settings.GeneralEditorSettingsSection.8b3f8e6b83',
              'Markdown review notes'
            )}
            description={t(
              'auto.components.settings.GeneralEditorSettingsSection.f80603d293',
              'Show note controls in Markdown views and include notes in agent handoffs.'
            )}
            checked={settings.markdownReviewToolsEnabled}
            onChange={() =>
              updateSettings({ markdownReviewToolsEnabled: !settings.markdownReviewToolsEnabled })
            }
          />
        </SearchableSetting>
      </SettingsGroup>
    </div>
  )
}
