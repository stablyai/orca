import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import PluginPanel from '@/components/right-sidebar/plugin-panels/PluginPanel'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { FACTORY_MAIN_TAB_KEY } from './quibo-factory-view'

export default function FactoryPage(): React.JSX.Element {
  const t = useTranslate()
  return (
    <RailPage as="main">
      <RailPageHeader
        title={t('app.factoryPage.title', 'Factory')}
        close={{
          label: t('app.factoryPage.close', 'Close Factory'),
          tooltip: t('app.factoryPage.close', 'Close Factory'),
          onClose: appStoreActions.closeFactoryPage
        }}
      />
      <PluginPanel tabKey={FACTORY_MAIN_TAB_KEY} surface="main" />
    </RailPage>
  )
}
