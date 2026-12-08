import { FolderOpen, FolderPlus, GitBranch } from '../components/icons/app-icons'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export type AddProjectWay = 'folder' | 'clone' | 'create'

/** The three ways to add a project, as one group: the Add project sheet and New workspace's empty state. */
export function AddProjectChoices({ onPick }: { onPick: (way: AddProjectWay) => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const icon = { size: 18, color: colors.textSecondary }
  return (
    <ListGroup separatorInset={LIST_LEADING_INSET}>
      <ListRow
        key="folder"
        leading={<FolderOpen {...icon} />}
        title={t('projectAdmission.openFolder', 'Open folder')}
        navigates
        onPress={() => onPick('folder')}
      />
      <ListRow
        key="clone"
        leading={<GitBranch {...icon} />}
        title={t('projectAdmission.cloneFromUrl', 'Clone from URL')}
        navigates
        onPress={() => onPick('clone')}
      />
      <ListRow
        key="create"
        leading={<FolderPlus {...icon} />}
        title={t('projectAdmission.newRepository', 'New repository')}
        navigates
        onPress={() => onPick('create')}
      />
    </ListGroup>
  )
}
