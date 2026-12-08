import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { hostOs } from '../../../platform/host-os'
import { MobileSlider } from '../../../components/controls/MobileSlider'
import { SettingsSection } from '../../../settings/settings-screen-frame'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { SegmentedControl, type Segment } from '../../../ui/components/SegmentedControl'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'
import {
  TERMINAL_FONT_WEIGHTS,
  TERMINAL_LINE_HEIGHTS,
  type TerminalFontId
} from '../terminal-font-style'
import {
  TERMINAL_MAX_FONT_PX,
  TERMINAL_MIN_FONT_PX,
  terminalFontPxForScale,
  terminalTextScaleForPx
} from '../terminal-text-scales'
import type { TerminalFontSettings } from '../use-terminal-font-settings'

type FontOption = { value: TerminalFontId; label: string; subtitle?: string; section: string }

function fontOptions(t: Translate): FontOption[] {
  const onDevice = t('app.terminalSettings.fontsOnDevice', 'On this device')
  const included = t('app.terminalSettings.fontsIncluded', 'Included with Orca')
  // The phone's OS, not the page's 'web'.
  const ios = hostOs() === 'ios'
  return [
    {
      value: 'system',
      label: ios ? 'SF Mono' : t('app.terminalSettings.systemMono', 'System mono'),
      subtitle: t('app.terminalSettings.defaultFont', 'Default'),
      section: onDevice
    },
    ...(ios ? [{ value: 'menlo' as const, label: 'Menlo', section: onDevice }] : []),
    { value: 'courier-new', label: 'Courier New', section: onDevice },
    { value: 'jetbrains-mono', label: 'JetBrains Mono', section: included },
    { value: 'fira-code', label: 'Fira Code', section: included },
    { value: 'geist-mono', label: 'Geist Mono', section: included }
  ]
}

export function terminalFontLabel(font: TerminalFontId, t: Translate): string {
  return fontOptions(t).find((option) => option.value === font)?.label ?? 'Menlo'
}

function lineSpacingSegments(t: Translate): Segment<string>[] {
  const labels = [
    t('app.terminalSettings.lineSpacingTight', 'Tight'),
    t('app.terminalSettings.lineSpacingNormal', 'Normal'),
    t('app.terminalSettings.lineSpacingRoomy', 'Roomy')
  ]
  return TERMINAL_LINE_HEIGHTS.map((value, index) => ({
    value: String(value),
    label: labels[index]!,
    testID: `terminal-line-spacing-${value}`
  }))
}

function weightSegments(t: Translate): Segment<string>[] {
  const labels = [
    t('app.terminalSettings.weightLight', 'Light'),
    t('app.terminalSettings.weightRegular', 'Regular'),
    t('app.terminalSettings.weightMedium', 'Medium')
  ]
  return TERMINAL_FONT_WEIGHTS.map((value, index) => ({
    value: String(value),
    label: labels[index]!,
    testID: `terminal-weight-${value}`
  }))
}

/** Font, size, line spacing and weight rows; the picker sheet renders at the screen root. */
export function TerminalFontSection({
  settings,
  onOpenFontPicker
}: {
  settings: TerminalFontSettings
  onOpenFontPicker: () => void
}) {
  const t = useMobileTranslation()
  const { fontStyle, selectFontStyle } = settings
  const px = terminalFontPxForScale(settings.textScale)
  const pointsLabel = terminalPointsLabel(px, t)
  return (
    <SettingsSection
      first
      footer={t('app.terminalSettings.pinchFooter', 'Pinch in a terminal to change the size.')}
    >
      <ListRow
        key="font"
        title={t('app.terminalSettings.font', 'Font')}
        value={terminalFontLabel(fontStyle.font, t)}
        navigates
        onPress={onOpenFontPicker}
      />
      <TerminalTextSizeRow
        key="size"
        px={px}
        value={pointsLabel}
        onPreview={(next) => settings.previewTextScale(terminalTextScaleForPx(next))}
        onCommit={(next) => settings.selectTextScale(terminalTextScaleForPx(next))}
      />
      <View key="lineSpacing" className={CONTROL_ROW_CLASS}>
        <Text>{t('app.terminalSettings.lineSpacing', 'Line spacing')}</Text>
        <SegmentedControl
          segments={lineSpacingSegments(t)}
          selected={String(fontStyle.lineHeight)}
          onSelect={(value) => selectFontStyle({ ...fontStyle, lineHeight: Number(value) })}
        />
      </View>
      <View key="weight" className={CONTROL_ROW_CLASS}>
        <Text>{t('app.terminalSettings.weight', 'Weight')}</Text>
        <SegmentedControl
          segments={weightSegments(t)}
          selected={String(fontStyle.weight)}
          onSelect={(value) => selectFontStyle({ ...fontStyle, weight: Number(value) })}
        />
      </View>
    </SettingsSection>
  )
}

export function terminalPointsLabel(px: number, t: Translate): string {
  return t('app.terminalSettings.sizePoints', '{{size}} pt', { size: px })
}

/** The size row: a slider whose drag previews each step and commits on release. */
function TerminalTextSizeRow({
  px,
  value,
  onPreview,
  onCommit
}: {
  px: number
  /** Shown beside the title, e.g. "13 pt". */
  value: string
  onPreview: (px: number) => void
  onCommit: (px: number) => void
}) {
  const t = useMobileTranslation()
  return (
    <View className={CONTROL_ROW_CLASS}>
      <View className="flex-row items-baseline justify-between">
        <Text>{t('app.terminalSettings.size', 'Size')}</Text>
        <Text tone="muted">{value}</Text>
      </View>
      <View className="flex-row items-center gap-2">
        <Text variant="caption" tone="muted">
          A
        </Text>
        <View className="flex-1">
          <MobileSlider
            value={px}
            min={TERMINAL_MIN_FONT_PX}
            max={TERMINAL_MAX_FONT_PX}
            onValueChange={onPreview}
            onSlidingComplete={onCommit}
            accessibilityLabel={t('app.terminalSettings.size', 'Size')}
            accessibilityValueText={terminalPointsLabel(px, t)}
          />
        </View>
        <Text variant="title" tone="muted">
          A
        </Text>
      </View>
    </View>
  )
}

/** The terminal font sheet: system fonts first, then the ones Orca ships. Picking closes it. */
export function TerminalFontPicker({
  visible,
  settings,
  onClose
}: {
  visible: boolean
  settings: Pick<TerminalFontSettings, 'fontStyle' | 'selectFontStyle'>
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const options = fontOptions(t)
  const sections = [...new Set(options.map((option) => option.section))]
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      header={
        <SheetHeader
          kind="picker"
          title={t('app.terminalSettings.fontPickerTitle', 'Terminal font')}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      {sections.map((section, index) => (
        <ListSection key={section} variant="plain" header={section} first={index === 0}>
          {options
            .filter((option) => option.section === section)
            .map((option) => (
              <ListRow
                key={option.value}
                title={option.label}
                subtitle={option.subtitle}
                selected={option.value === settings.fontStyle.font}
                onPress={() => {
                  settings.selectFontStyle({ ...settings.fontStyle, font: option.value })
                  onClose()
                }}
              />
            ))}
        </ListSection>
      ))}
    </Sheet>
  )
}

// A settings row holding a control under its title: Paper's row inset, 8 between them.
const CONTROL_ROW_CLASS = 'gap-2 px-4 py-3'
