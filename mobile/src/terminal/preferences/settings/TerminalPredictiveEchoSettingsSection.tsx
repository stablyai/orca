import { useState } from 'react'
import type {
  PredictiveEchoMode,
  PredictiveEchoStyle
} from '../../../../../src/shared/terminal/predictive-echo/contracts'
import { ListRow } from '../../../components/list/ListGroup'
import { PickerModal, type PickerOption } from '../../../components/sheets/PickerModal'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { SettingsSection } from '../../../settings/settings-screen-frame'
import type { MobileTerminalPredictiveEchoSettings } from '../use-terminal-predictive-echo-settings'

type PickerKind = 'mode' | 'style' | null

function predictiveEchoModeOptions(t: Translate): PickerOption<PredictiveEchoMode>[] {
  return [
    {
      value: 'off',
      label: t('app.terminalSettings.predictiveEchoOff', 'Off'),
      subtitle: t(
        'app.terminalSettings.predictiveEchoOffDetail',
        'Letters show once your computer answers.'
      )
    },
    {
      value: 'auto',
      label: t('app.terminalSettings.predictiveEchoAuto', 'Automatic'),
      subtitle: t('app.terminalSettings.predictiveEchoAutoDetail', 'Only on slow connections.')
    },
    {
      value: 'always',
      label: t('app.terminalSettings.predictiveEchoAlways', 'Always'),
      subtitle: t(
        'app.terminalSettings.predictiveEchoAlwaysDetail',
        'On every connection, once the prompt shows what you type.'
      )
    }
  ]
}

function predictiveEchoStyleOptions(t: Translate): PickerOption<PredictiveEchoStyle>[] {
  return [
    {
      value: 'underline',
      label: t('app.terminalSettings.predictiveEchoStyleUnderline', 'Underline')
    },
    { value: 'dim', label: t('app.terminalSettings.predictiveEchoStyleDim', 'Dim') },
    { value: 'none', label: t('app.terminalSettings.predictiveEchoStyleNone', 'None') }
  ]
}

export function useTerminalPredictiveEchoSettingsUi(
  settings: MobileTerminalPredictiveEchoSettings
) {
  const t = useMobileTranslation()
  const [openPicker, setOpenPicker] = useState<PickerKind>(null)
  const modeOptions = predictiveEchoModeOptions(t)
  const styleOptions = predictiveEchoStyleOptions(t)
  const modeLabel =
    modeOptions.find((o) => o.value === settings.mode)?.label ?? modeOptions[0]!.label
  const styleLabel =
    styleOptions.find((o) => o.value === settings.style)?.label ?? styleOptions[0]!.label

  const section = (
    <SettingsSection
      title={t('app.terminalSettings.typingHeading', 'Typing')}
      footer={t(
        'app.terminalSettings.predictiveEchoFooter',
        'Letters show before your computer answers.'
      )}
    >
      <ListRow
        key="predictive-echo-mode"
        title={t('app.terminalSettings.predictiveEcho', 'Show typing at once')}
        value={modeLabel}
        picker
        onPress={() => setOpenPicker('mode')}
      />
      <ListRow
        key="predictive-echo-style"
        title={t('app.terminalSettings.predictiveEchoStyle', 'Predicted text style')}
        value={styleLabel}
        picker
        onPress={() => setOpenPicker('style')}
      />
    </SettingsSection>
  )

  const overlays = (
    <>
      <PickerModal<PredictiveEchoMode>
        visible={openPicker === 'mode'}
        title={t('app.terminalSettings.predictiveEcho', 'Show typing at once')}
        options={modeOptions}
        selected={settings.mode}
        onSelect={settings.setMode}
        onClose={() => setOpenPicker(null)}
      />
      <PickerModal<PredictiveEchoStyle>
        visible={openPicker === 'style'}
        title={t('app.terminalSettings.predictiveEchoStyle', 'Predicted text style')}
        options={styleOptions}
        selected={settings.style}
        onSelect={settings.setStyle}
        onClose={() => setOpenPicker(null)}
      />
    </>
  )

  return { section, overlays }
}
