// Add project's views, shown as the content of the drawer that opened them (New workspace's, or Tasks' Not in
// Orca): choose a way, then a folder on the computer, a clone, or a new repo. Never a sheet over that drawer.
import { WifiOff } from 'lucide-react-native'
import { EmptyState } from '../ui/components/EmptyState'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'
import { middleClipName } from '../components/list/MiddleClippedText'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { HostFolderBrowserPage, type HostFolder } from '../host-folders/HostFolderBrowserPage'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerSelection } from '../platform/haptics/haptics'
import { AddProjectChoices } from './AddProjectChoices'
import { CloneRepositoryView, NewRepositoryView } from './AddProjectFormViews'
import type { AddProjectPage } from './add-project-flow-types'
import type { AddProjectFlow } from './use-add-project-flow'

/** The folder browser fills the drawer, as bot import's does; the other views size it to their content. */
export function addProjectViewFills(page: AddProjectPage | null): boolean {
  return page === 'folder' || page === 'cloneInto' || page === 'createIn'
}

/** True while the drawer must not be swiped away: an add or create is being sent. */
export function addProjectViewBusy<Tag>(flow: AddProjectFlow<Tag>): boolean {
  return flow.folder.adding || flow.createForm.creating
}

export function AddProjectView<Tag>({ flow }: { flow: AddProjectFlow<Tag> }) {
  const t = useMobileTranslation()
  const { page, host } = flow

  if (page === null) {
    return null
  }
  if (!host) {
    // The chosen computer dropped out: say so and offer the way out, never another computer's views.
    return (
      <>
        <SheetHeader
          title={t('projectAdmission.addProject', 'Add project')}
          onBack={{ label: t('common.back', 'Back'), onPress: flow.exit }}
        />
        <EmptyState
          icon={WifiOff}
          title={t('projectAdmission.hostUnavailable', 'That computer isn’t reachable')}
          action={{ label: t('common.close', 'Close'), onPress: flow.exit }}
        />
      </>
    )
  }
  const onHost = t('hostFolders.onHost', 'On {{host}}', { host: host.label })
  if (page === 'clone') {
    return <CloneRepositoryView flow={flow} subtitle={onHost} />
  }
  if (page === 'create') {
    return <NewRepositoryView flow={flow} subtitle={onHost} />
  }
  if (addProjectViewFills(page)) {
    const addLabel = (folder: HostFolder) => {
      const name = middleClipName(folder.baseName)
      return folder.isGitRepo
        ? t('projectAdmission.addRepo', 'Add “{{name}}”', { name })
        : t('projectAdmission.addAsFolder', 'Add “{{name}}” as a folder', { name })
    }
    return (
      <HostFolderBrowserPage
        // A new host or purpose starts a fresh browse.
        key={`${host.key}:${page}`}
        client={host.client}
        hostLabel={host.label}
        markGitRepos={page === 'folder'}
        startPath={
          page === 'cloneInto'
            ? (flow.cloneForm.into ?? undefined)
            : page === 'createIn'
              ? (flow.createForm.parent ?? undefined)
              : undefined
        }
        onBack={() => flow.back(page)}
        {...(page === 'folder'
          ? {
              pickLabel: addLabel,
              onPick: (folder: HostFolder) => void flow.folder.addFolder(folder),
              picking: flow.folder.adding,
              pickError: flow.folder.addError
            }
          : { onPick: flow.pickParent })}
      />
    )
  }
  return (
    <>
      <SheetHeader
        title={t('projectAdmission.addProject', 'Add project')}
        subtitle={onHost}
        onBack={{ label: t('common.back', 'Back'), onPress: () => flow.back('choose') }}
      />
      {flow.hosts.length > 1 ? (
        <>
          {/* ListSection's grouped header and card, on the drawer's own 16 margin. */}
          <View className="px-4 pt-4 pb-2">
            <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
              {t('projectAdmission.computer', 'Computer')}
            </Text>
          </View>
          <View className="overflow-hidden rounded-lg bg-card">
            <ListSection variant="plain">
              {flow.hosts.map((candidate) => (
                <ListRow
                  key={candidate.key}
                  title={candidate.label}
                  role="radio"
                  selected={candidate.key === host.key}
                  onPress={() => {
                    if (candidate.key !== host.key) {
                      triggerSelection()
                    }
                    flow.chooseHost(candidate.key)
                  }}
                />
              ))}
            </ListSection>
          </View>
          <View className="h-6" />
        </>
      ) : null}
      <AddProjectChoices onPick={(way) => flow.go(way)} />
    </>
  )
}
