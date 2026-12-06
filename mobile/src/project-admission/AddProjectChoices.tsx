import { FolderOpen, FolderPlus, GitBranch } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { View } from '../ui/primitives'

export type AddProjectWay = 'folder' | 'clone' | 'create'

/** The three ways to add a project, as one group: the Add project sheet and New workspace's empty state. */
export function AddProjectChoices({ onPick }: { onPick: (way: AddProjectWay) => void }) {
  const t = useMobileTranslation()
  // Both hosts are drawers that already keep the 16 margin, so the card goes without ListSection's own.
  return (
    <View className="self-stretch overflow-hidden rounded-lg bg-card">
      <ListSection variant="plain">
        <ListRow
          key="folder"
          leading={{ kind: 'icon', icon: FolderOpen }}
          title={t('projectAdmission.openFolder', 'Open folder')}
          navigates
          onPress={() => onPick('folder')}
        />
        <ListRow
          key="clone"
          leading={{ kind: 'icon', icon: GitBranch }}
          title={t('projectAdmission.cloneFromUrl', 'Clone from URL')}
          navigates
          onPress={() => onPick('clone')}
        />
        <ListRow
          key="create"
          leading={{ kind: 'icon', icon: FolderPlus }}
          title={t('projectAdmission.newRepository', 'New repository')}
          navigates
          onPress={() => onPick('create')}
        />
      </ListSection>
    </View>
  )
}
