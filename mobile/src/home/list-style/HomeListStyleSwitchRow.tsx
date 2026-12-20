import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { setHomeListStyle, useHomeListSimple } from './home-list-style'

/** The lasting switch, in the Sessions filter sheet and Workspace options. */
export function HomeListStyleSwitchRow() {
  const t = useMobileTranslation()
  const simple = useHomeListSimple()
  return (
    <SwitchRow
      label={t('homeListStyle.switch', 'Simple list')}
      detail={t('homeListStyle.switchDetail', 'One line per session and workspace')}
      value={simple}
      onChange={(value) => setHomeListStyle(value ? 'simple' : 'classic', 'options')}
    />
  )
}
