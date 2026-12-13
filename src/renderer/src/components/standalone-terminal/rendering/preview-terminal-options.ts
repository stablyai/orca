import type { ITerminalInitOnlyOptions, ITerminalOptions, ITheme } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { DashboardCardTerminalInput } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { resolveTerminalFontWeights } from '../../../../../shared/terminal/appearance/terminal-fonts'
import { normalizeTerminalLineHeight } from '../../../../../shared/terminal/appearance/terminal-line-height-settings'
import { normalizeTerminalLetterSpacing } from '../../../../../shared/terminal/appearance/terminal-letter-spacing-settings'
import {
  buildDefaultTerminalOptions,
  normalizeTerminalFastScrollSensitivity,
  normalizeTerminalScrollSensitivity,
  resolveTerminalCursorInactiveStyle,
  resolveTerminalBoldBrightColors,
  resolveTerminalScrollOnUserInput
} from '@/lib/pane-manager/pane-terminal-options'
import { buildLocalConptyTerminalOptions } from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { buildFontFamily } from '../../../../../shared/styles/monospace-font-family'
import { pluginFontFamilyWhenLoaded } from '@/store/plugins/appearance/plugin-fonts'
import {
  resolveAppearanceMinimumContrastRatio,
  type EffectiveTerminalAppearance
} from '@/lib/terminal/appearance/terminal-theme'

/** Options a live settings change can write onto an open preview terminal. */
export function buildPreviewAppearanceOptions(
  settings: GlobalSettings | null,
  macOptionIsMeta: boolean,
  forcedColors = false
): Partial<ITerminalOptions> {
  const cursorStyle = settings?.terminalCursorStyle ?? 'block'
  const fontWeights = resolveTerminalFontWeights(
    settings?.terminalFontWeight,
    settings?.terminalFontWeightBold
  )
  return {
    fontSize: settings?.terminalFontSize ?? 14,
    fontFamily: buildFontFamily(pluginFontFamilyWhenLoaded(settings?.terminalFontFamily ?? '')),
    fontWeight: fontWeights.fontWeight,
    fontWeightBold: fontWeights.fontWeightBold,
    cursorStyle,
    cursorInactiveStyle: resolveTerminalCursorInactiveStyle(cursorStyle),
    cursorBlink: settings?.terminalCursorBlink ?? true,
    scrollSensitivity: normalizeTerminalScrollSensitivity(settings?.terminalScrollSensitivity),
    fastScrollSensitivity: normalizeTerminalFastScrollSensitivity(
      settings?.terminalFastScrollSensitivity
    ),
    scrollOnUserInput: resolveTerminalScrollOnUserInput(settings?.terminalScrollOnUserInput),
    drawBoldTextInBrightColors: resolveTerminalBoldBrightColors(settings?.terminalBoldBrightColors),
    lineHeight: normalizeTerminalLineHeight(settings?.terminalLineHeight),
    letterSpacing: normalizeTerminalLetterSpacing(settings?.terminalLetterSpacing),
    wordSeparator: settings?.terminalWordSeparator,
    // Why only 'true': 'left'/'right' are handled by the keydown policy, which needs Option composable at the xterm level.
    macOptionIsMeta,
    // Why: xterm renders an alpha background opaque unless transparency is on (matches applyTerminalAppearance).
    // Why forced colors: the OS canvas stays opaque.
    allowTransparency:
      !forcedColors &&
      settings?.terminalBackgroundOpacity !== undefined &&
      settings.terminalBackgroundOpacity < 1
  }
}

/** The live appearance options plus theme and contrast: what an open preview takes when appearance changes. */
export function buildPreviewLiveAppearanceOptions(
  settings: GlobalSettings | null,
  macOptionIsMeta: boolean,
  theme: ITheme | null,
  appearance: Pick<EffectiveTerminalAppearance, 'mode' | 'forcedColors'>
): Partial<ITerminalOptions> {
  return {
    ...buildPreviewAppearanceOptions(settings, macOptionIsMeta, appearance.forcedColors),
    theme: theme ?? undefined,
    minimumContrastRatio: resolveAppearanceMinimumContrastRatio(
      appearance,
      theme?.background,
      settings?.terminalMinimumContrastRatio
    )
  }
}

// Why: local ConPTY CLIs read the advertisement but can't decode CSI-u (#2434); mirror the pane's withhold.
export function previewAdvertisesKittyKeyboard(
  terminalInput: DashboardCardTerminalInput | null
): boolean {
  return !terminalInput || terminalInput.kittyKeyboardAdvertised
}

/** Match pane negotiation and appearance while limiting scrollback to the short history main serializes. */
export function buildPreviewTerminalOptions(args: {
  settings: GlobalSettings | null
  terminalInput: DashboardCardTerminalInput | null
  macOptionIsMeta: boolean
  theme: ITheme | null
  appearance: Pick<EffectiveTerminalAppearance, 'mode' | 'forcedColors'>
  cols: number
  rows: number
  scrollback: number
}): ITerminalOptions & ITerminalInitOnlyOptions {
  const hostCompatibility: Partial<ITerminalOptions> = {
    ...(args.terminalInput?.localWindowsConpty
      ? buildLocalConptyTerminalOptions(args.terminalInput.osRelease)
      : {}),
    ...(previewAdvertisesKittyKeyboard(args.terminalInput)
      ? {}
      : { vtExtensions: { kittyKeyboard: false } })
  }
  return {
    ...buildDefaultTerminalOptions(),
    ...buildPreviewLiveAppearanceOptions(
      args.settings,
      args.macOptionIsMeta,
      args.theme,
      args.appearance
    ),
    ...hostCompatibility,
    cols: args.cols,
    rows: args.rows,
    scrollback: args.scrollback
  }
}
