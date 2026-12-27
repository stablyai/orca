import type { PredictiveEchoStyle } from '../../../../../shared/terminal/predictive-echo/contracts'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { searchKeywords } from '../search/settings-search-keywords'
import { useTranslate } from '@/i18n/use-translate'

export function PredictedTextStyleSetting({
  style,
  onStyleChange
}: {
  style: PredictiveEchoStyle
  onStyleChange: (style: PredictiveEchoStyle) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      title={t('components.settings.TerminalPredictiveEcho.styleTitle', 'Predicted text style')}
      description={t(
        'components.settings.TerminalPredictiveEcho.styleDescription',
        'Style typed text until the remote host confirms it.'
      )}
      keywords={searchKeywords(
        [
          ['components.settings.terminal.search.predictive', 'predictive'],
          ['components.settings.terminal.search.echo', 'echo'],
          ['components.settings.terminal.search.underline', 'underline'],
          ['components.settings.terminal.search.dim', 'dim'],
          ['components.settings.terminal.search.style', 'style'],
          ['components.settings.terminal.search.remote', 'remote'],
          ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal']
        ],
        t
      )}
    >
      <SettingsRow
        label={t('components.settings.TerminalPredictiveEcho.styleTitle', 'Predicted text style')}
        description={t(
          'components.settings.TerminalPredictiveEcho.styleDescription',
          'Style typed text until the remote host confirms it.'
        )}
        control={
          <SettingsSegmentedControl
            ariaLabel={t(
              'components.settings.TerminalPredictiveEcho.styleTitle',
              'Predicted text style'
            )}
            value={style}
            onChange={onStyleChange}
            options={[
              {
                value: 'underline',
                label: t('components.settings.TerminalPredictiveEcho.styleUnderline', 'Underline')
              },
              {
                value: 'dim',
                label: t('components.settings.TerminalPredictiveEcho.styleDim', 'Dim')
              },
              {
                value: 'none',
                label: t('components.settings.TerminalPredictiveEcho.styleNone', 'None')
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
