import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { LibraryView } from './LibraryView'

export default function LibraryPage(): React.JSX.Element {
  const t = useTranslate()
  return (
    <RailPage as="main">
      <RailPageHeader
        title={t('app.libraryPage.title', 'Library')}
        close={{
          label: t('app.libraryPage.close', 'Close Library'),
          tooltip: t('app.libraryPage.close', 'Close Library'),
          onClose: appStoreActions.closeLibraryPage
        }}
      />
      <LibraryView items={[]} />
    </RailPage>
  )
}
