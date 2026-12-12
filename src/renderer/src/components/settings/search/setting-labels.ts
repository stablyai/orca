import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'

// Getters read the active UI language on every access without changing the record shape.
export const SETTING_LABELS: Partial<Record<keyof GlobalSettings, string>> = {
  get terminalFontSize() {
    return translate('auto.components.settings.settingLabels.terminalFontSize', 'Font Size')
  },
  get terminalFontFamily() {
    return translate('auto.components.settings.settingLabels.terminalFontFamily', 'Font Family')
  },
  get editorFontFamily() {
    return translate(
      'auto.components.settings.settingLabels.editorFontFamily',
      'Editor Font Family'
    )
  },
  get terminalFontWeight() {
    return translate('auto.components.settings.settingLabels.terminalFontWeight', 'Font Weight')
  },
  get terminalLineHeight() {
    return translate('auto.components.settings.settingLabels.terminalLineHeight', 'Line Height')
  },
  get terminalScrollSensitivity() {
    return translate(
      'auto.components.settings.settingLabels.terminalScrollSensitivity',
      'Normal Scroll Speed'
    )
  },
  get terminalFastScrollSensitivity() {
    return translate(
      'auto.components.settings.settingLabels.terminalFastScrollSensitivity',
      'Fast Scroll Speed'
    )
  },
  get terminalTuiScrollSensitivity() {
    return translate(
      'auto.components.settings.settingLabels.terminalTuiScrollSensitivity',
      'TUI Scroll Speed'
    )
  },
  get terminalBackgroundOpacity() {
    return translate(
      'auto.components.settings.settingLabels.terminalBackgroundOpacity',
      'Background Opacity'
    )
  },
  get terminalMinimumContrastRatio() {
    return translate(
      'auto.components.settings.settingLabels.terminalMinimumContrastRatio',
      'Color Contrast'
    )
  },
  get terminalCursorStyle() {
    return translate('auto.components.settings.settingLabels.terminalCursorStyle', 'Cursor Style')
  },
  get terminalCursorBlink() {
    return translate('auto.components.settings.settingLabels.terminalCursorBlink', 'Cursor Blink')
  },
  get terminalBoldBrightColors() {
    return translate(
      'auto.components.settings.settingLabels.terminalBoldBrightColors',
      'Bold in Bright Colors'
    )
  },
  get terminalCursorOpacity() {
    return translate(
      'auto.components.settings.settingLabels.terminalCursorOpacity',
      'Cursor Opacity'
    )
  },
  get terminalMouseHideWhileTyping() {
    return translate(
      'auto.components.settings.settingLabels.terminalMouseHideWhileTyping',
      'Mouse Hide While Typing'
    )
  },
  get terminalInlineImages() {
    return translate('auto.components.settings.settingLabels.terminalInlineImages', 'Inline Images')
  },
  get terminalWordSeparator() {
    return translate(
      'auto.components.settings.settingLabels.terminalWordSeparator',
      'Word Separator'
    )
  },
  get primarySelectionMiddleClickPaste() {
    return translate(
      'auto.components.settings.settingLabels.primarySelectionMiddleClickPaste',
      'Middle-click Paste from Selection'
    )
  },
  get terminalFocusFollowsMouse() {
    return translate(
      'auto.components.settings.settingLabels.terminalFocusFollowsMouse',
      'Focus Follows Mouse'
    )
  },
  get terminalScrollOnUserInput() {
    return translate(
      'auto.components.settings.settingLabels.terminalScrollOnUserInput',
      'Scroll to Bottom on Input'
    )
  },
  get terminalAgentExitResumePrompt() {
    return translate(
      'auto.components.settings.settingLabels.terminalAgentExitResumePrompt',
      'Offer to Resume a Stopped Agent'
    )
  },
  get terminalColorOverrides() {
    return translate(
      'auto.components.settings.settingLabels.terminalColorOverrides',
      'Color Overrides'
    )
  },
  get terminalColorOverridesLight() {
    return translate(
      'auto.components.settings.settingLabels.terminalColorOverridesLight',
      'Light Color Overrides'
    )
  },
  get terminalThemeDark() {
    return translate('auto.components.settings.settingLabels.terminalThemeDark', 'Terminal Theme')
  },
  get terminalThemeLight() {
    return translate(
      'auto.components.settings.settingLabels.terminalThemeLight',
      'Light Terminal Theme'
    )
  },
  get terminalUseSeparateLightTheme() {
    return translate(
      'auto.components.settings.settingLabels.terminalUseSeparateLightTheme',
      'Separate Light Theme'
    )
  },
  get terminalCustomThemes() {
    return translate(
      'auto.components.settings.settingLabels.terminalCustomThemes',
      'Imported Themes'
    )
  },
  get claudeCodeThemeSync() {
    return translate(
      'auto.components.settings.settingLabels.claudeCodeThemeSync',
      'Match Claude Code to Terminal Theme'
    )
  },
  get terminalMacOptionAsAlt() {
    return translate('auto.components.settings.TerminalPane.0a10420e1a', 'Option as Alt')
  },
  get terminalPaddingX() {
    return translate('auto.components.settings.settingLabels.terminalPaddingX', 'Padding X')
  },
  get terminalPaddingY() {
    return translate('auto.components.settings.settingLabels.terminalPaddingY', 'Padding Y')
  },
  get terminalDividerColorDark() {
    return translate(
      'auto.components.settings.settingLabels.terminalDividerColorDark',
      'Divider Color (Dark)'
    )
  },
  get terminalDividerColorLight() {
    return translate(
      'auto.components.settings.settingLabels.terminalDividerColorLight',
      'Divider Color (Light)'
    )
  },
  get terminalInactivePaneOpacity() {
    return translate(
      'auto.components.settings.settingLabels.terminalInactivePaneOpacity',
      'Inactive Pane Opacity'
    )
  },
  get windowMaterial() {
    return translate('auto.components.settings.settingLabels.windowMaterial', 'Window Material')
  }
}
