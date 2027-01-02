import { useId, useState } from 'react'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { EditorBracketGuideMode } from '#shared/editor/appearance/editor-guide-settings-types'
import { isEditorRulers, parseEditorRulers } from '#shared/editor/editor-rulers'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Input } from '../../ui/input'
import { Switch } from '../../ui/switch'
import { cn } from '@/lib/class-names'
import { SettingsDisabledControlTooltip } from '../form-controls/SettingsDisabledControlTooltip'
import { searchKeywords } from '../search/settings-search-keywords'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'

export function getEditorGuideSearchEntries(t: Translate = translate) {
  const bracketKeywords = searchKeywords(
    [
      ['settings.general.editorGuides.keywordBracket', 'bracket'],
      ['settings.general.editorGuides.keywordPair', 'pair'],
      ['settings.general.editorGuides.keywordColor', 'color', { aliases: ['colorization'] }]
    ],
    t
  )
  const guideKeywords = searchKeywords(
    [
      ['settings.general.editorGuides.keywordBracket', 'bracket'],
      ['settings.general.editorGuides.keywordGuide', 'guide'],
      ['settings.general.editorGuides.keywordHorizontal', 'horizontal'],
      ['settings.general.editorGuides.keywordHighlight', 'highlight']
    ],
    t
  )
  return {
    colors: {
      title: t('settings.general.editorGuides.colorsTitle', 'Bracket pair colors'),
      description: t(
        'settings.general.editorGuides.colorsDescription',
        'Give each pair of matching brackets a color in editors and diffs.'
      ),
      keywords: bracketKeywords
    },
    guides: {
      title: t('settings.general.editorGuides.guidesTitle', 'Bracket pair guides'),
      description: t(
        'settings.general.editorGuides.guidesDescription',
        'Draw lines that connect matching brackets.'
      ),
      keywords: guideKeywords
    },
    horizontal: {
      title: t('settings.general.editorGuides.horizontalTitle', 'Horizontal bracket guides'),
      description: t(
        'settings.general.editorGuides.horizontalDescription',
        'Extend the lines across to each bracket.'
      ),
      keywords: guideKeywords
    },
    highlight: {
      title: t('settings.general.editorGuides.highlightTitle', 'Highlight active bracket pair'),
      description: t(
        'settings.general.editorGuides.highlightDescription',
        'Make the lines around the cursor stand out.'
      ),
      keywords: guideKeywords
    },
    indent: {
      title: t('settings.general.editorGuides.indentTitle', 'Indent guides'),
      description: t(
        'settings.general.editorGuides.indentDescription',
        'Draw vertical lines that show indentation levels.'
      ),
      keywords: searchKeywords(
        [
          ['settings.general.editorGuides.keywordIndent', 'indentation'],
          ['settings.general.editorGuides.keywordGuide', 'guide']
        ],
        t
      )
    },
    rulers: {
      title: t('settings.general.editorGuides.rulersTitle', 'Rulers'),
      description: t(
        'settings.general.editorGuides.rulersDescription',
        'Draw vertical lines at these columns, such as 80, 120.'
      ),
      keywords: searchKeywords(
        [
          ['settings.general.editorGuides.keywordRuler', 'ruler'],
          ['settings.general.editorGuides.keywordColumn', 'column'],
          ['settings.general.editorGuides.keywordLineLength', 'line length']
        ],
        t
      )
    }
  }
}

type EditorGuideSettingsProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function EditorGuideSettings({
  settings,
  updateSettings
}: EditorGuideSettingsProps): React.JSX.Element {
  const t = useTranslate()
  const entries = getEditorGuideSearchEntries(t)
  const colors = settings.editorBracketPairColors !== false
  const indent = settings.editorIndentGuides !== false
  const guides = settings.editorBracketPairGuides ?? 'off'
  const needsGuides =
    guides === 'off'
      ? t('settings.general.editorGuides.needsGuides', 'Turn on bracket pair guides first.')
      : undefined
  return (
    <>
      <SearchableSetting id={GENERAL_SETTING_ANCHORS.bracketColors} {...entries.colors}>
        <SettingsSwitchRow
          label={entries.colors.title}
          description={entries.colors.description}
          checked={colors}
          onChange={() => updateSettings({ editorBracketPairColors: !colors })}
        />
      </SearchableSetting>
      <SearchableSetting id={GENERAL_SETTING_ANCHORS.indentGuides} {...entries.indent}>
        <SettingsSwitchRow
          label={entries.indent.title}
          description={entries.indent.description}
          checked={indent}
          onChange={() => updateSettings({ editorIndentGuides: !indent })}
        />
      </SearchableSetting>
      <SearchableSetting id={GENERAL_SETTING_ANCHORS.bracketGuides} {...entries.guides}>
        <BracketGuideModeRow
          {...entries.guides}
          value={guides}
          onChange={(mode) => updateSettings({ editorBracketPairGuides: mode })}
        />
      </SearchableSetting>
      <SearchableSetting
        id={GENERAL_SETTING_ANCHORS.horizontalBracketGuides}
        {...entries.horizontal}
      >
        <BracketGuideModeRow
          {...entries.horizontal}
          value={settings.editorHorizontalBracketGuides ?? 'active'}
          disabledReason={needsGuides}
          onChange={(mode) => updateSettings({ editorHorizontalBracketGuides: mode })}
        />
      </SearchableSetting>
      <SearchableSetting id={GENERAL_SETTING_ANCHORS.activeBracketPair} {...entries.highlight}>
        <HighlightActivePairRow
          {...entries.highlight}
          checked={settings.editorHighlightActiveBracketPair !== false}
          disabledReason={needsGuides}
          onChange={(checked) => updateSettings({ editorHighlightActiveBracketPair: checked })}
        />
      </SearchableSetting>
      <SearchableSetting id={GENERAL_SETTING_ANCHORS.rulers} {...entries.rulers}>
        <RulersRow
          {...entries.rulers}
          value={settings.editorRulers}
          onChange={(rulers) => updateSettings({ editorRulers: rulers })}
        />
      </SearchableSetting>
    </>
  )
}

function rowLabel(title: string, disabledReason: string | undefined): React.ReactNode {
  return disabledReason ? <span className="text-muted-foreground">{title}</span> : title
}

function BracketGuideModeRow({
  title,
  description,
  value,
  disabledReason,
  onChange
}: {
  title: string
  description: string
  value: EditorBracketGuideMode
  disabledReason?: string
  onChange: (mode: EditorBracketGuideMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const disabled = disabledReason !== undefined
  return (
    <SettingsRow
      label={rowLabel(title, disabledReason)}
      description={description}
      control={
        <div className={cn(disabled && 'opacity-50')}>
          <SettingsSegmentedControl<EditorBracketGuideMode>
            ariaLabel={title}
            value={value}
            onChange={onChange}
            options={[
              {
                value: 'off',
                label: t('settings.general.editorGuides.modeOff', 'Off'),
                disabled,
                tooltip: disabledReason
              },
              {
                value: 'active',
                label: t('settings.general.editorGuides.modeActive', 'Active pair'),
                disabled,
                tooltip: disabledReason
              },
              {
                value: 'all',
                label: t('settings.general.editorGuides.modeAll', 'All'),
                disabled,
                tooltip: disabledReason
              }
            ]}
          />
        </div>
      }
    />
  )
}

function HighlightActivePairRow({
  title,
  description,
  checked,
  disabledReason,
  onChange
}: {
  title: string
  description: string
  checked: boolean
  disabledReason: string | undefined
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  const switchId = useId()
  return (
    <SettingsRow
      label={rowLabel(title, disabledReason)}
      htmlFor={switchId}
      description={description}
      descriptionId={`${switchId}-description`}
      control={
        <SettingsDisabledControlTooltip reason={disabledReason}>
          <Switch
            id={switchId}
            aria-describedby={`${switchId}-description ${switchId}-reason`}
            checked={checked}
            // Stays focusable, so keyboard and screen reader users can reach the reason.
            aria-disabled={disabledReason ? true : undefined}
            onCheckedChange={disabledReason ? undefined : onChange}
          />
          <span id={`${switchId}-reason`} className="sr-only">
            {disabledReason}
          </span>
        </SettingsDisabledControlTooltip>
      }
    />
  )
}

function RulersRow({
  title,
  description,
  value,
  onChange
}: {
  title: string
  description: string
  value: number[] | undefined
  onChange: (rulers: number[]) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const saved = isEditorRulers(value) ? value.join(', ') : ''
  const [draft, setDraft] = useState(saved)
  const [edited, setEdited] = useState(false)
  const [previousSaved, setPreviousSaved] = useState(saved)
  if (saved !== previousSaved) {
    setPreviousSaved(saved)
    // A save can finish after the user has typed more.
    if (!edited) {
      setDraft(saved)
    }
  }
  const typed = parseEditorRulers(draft)

  const settle = (text: string): void => {
    setDraft(text)
    setEdited(false)
  }
  const commit = (): void | Promise<void> => {
    const next = typed?.join(', ') ?? saved
    settle(next)
    if (typed && next !== saved) {
      return onChange(typed)
    }
  }
  useSaveBeforeWindowClose(draft, async () => commit())

  return (
    <SettingsRow
      label={title}
      htmlFor={inputId}
      description={description}
      descriptionId={`${inputId}-description`}
      control={
        <Input
          id={inputId}
          value={draft}
          placeholder={t('settings.general.editorGuides.rulersNone', 'None')}
          aria-describedby={`${inputId}-description`}
          aria-invalid={typed === null}
          onChange={(event) => {
            setDraft(event.target.value)
            setEdited(true)
          }}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              void commit()
            }
            if (event.key === 'Escape' && draft !== saved) {
              // Settings closes on an Escape nothing has handled.
              event.preventDefault()
              settle(saved)
            }
          }}
          className="w-32"
        />
      }
    />
  )
}
