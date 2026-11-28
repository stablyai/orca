// Add project's sheets over New workspace (or Tasks): choose a way, then a folder on the computer, a clone, or a new repo.
import { View } from 'react-native'
import { WifiOff } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { middleClipName } from '../components/list/MiddleClippedText'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { HostFolderBrowserPage, type HostFolder } from '../host-folders/HostFolderBrowserPage'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { getRuntimePathBasename } from '../../../src/shared/file-access/cross-platform-path'
import { AddProjectChoices } from './AddProjectChoices'
import { CloneRepositorySheet, NewRepositorySheet } from './AddProjectFormSheets'
import type { AddProjectFlow } from './use-add-project-flow'

export function AddProjectDrawers<Tag>({
  flow,
  visible
}: {
  flow: AddProjectFlow<Tag>
  visible: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { page, host } = flow
  if (!host) {
    // The chosen computer dropped out: say so and offer the way out, never another computer's sheets.
    return (
      <BottomDrawer visible={visible && page !== null && page !== 'transition'} onClose={flow.exit}>
        <SheetHeader
          title={t('projectAdmission.addProject', 'Add project')}
          onBack={{ label: t('common.back', 'Back'), onPress: flow.exit }}
        />
        <MobileStateView
          icon={WifiOff}
          title={t('projectAdmission.hostUnavailable', 'That computer isn’t reachable')}
          action={{ label: t('common.close', 'Close'), onPress: flow.exit }}
        />
      </BottomDrawer>
    )
  }
  const onHost = t('hostFolders.onHost', 'On {{host}}', { host: host.label })
  const addLabel = (folder: HostFolder) => {
    const name = middleClipName(getRuntimePathBasename(folder.path) || folder.path)
    return folder.isGitRepo
      ? t('projectAdmission.addRepo', 'Add “{{name}}”', { name })
      : t('projectAdmission.addAsFolder', 'Add “{{name}}” as a folder', { name })
  }
  const browsing = page === 'folder' || page === 'cloneInto' || page === 'createIn'
  return (
    <>
      <BottomDrawer visible={visible && page === 'choose'} onClose={() => flow.back('choose')}>
        <SheetHeader
          title={t('projectAdmission.addProject', 'Add project')}
          subtitle={onHost}
          onBack={{ label: t('common.back', 'Back'), onPress: () => flow.back('choose') }}
        />
        {flow.hosts.length > 1 ? (
          <>
            <SectionHeader first title={t('projectAdmission.computer', 'Computer')} />
            <ListGroup>
              {flow.hosts.map((candidate) => (
                <ListRow
                  key={candidate.key}
                  title={candidate.label}
                  selected={candidate.key === host.key}
                  onPress={() => flow.chooseHost(candidate.key)}
                />
              ))}
            </ListGroup>
            <View style={styles.gap} />
          </>
        ) : null}
        <AddProjectChoices onPick={(way) => flow.go(way)} />
      </BottomDrawer>

      <BottomDrawer
        visible={visible && browsing}
        onClose={() => page && page !== 'transition' && flow.back(page)}
        fillAvailable
        contentScrollable={false}
        dragContentToDismiss={false}
        dismissible={!flow.folder.adding}
      >
        {browsing ? (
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
        ) : null}
      </BottomDrawer>

      <CloneRepositorySheet visible={visible && page === 'clone'} flow={flow} subtitle={onHost} />
      <NewRepositorySheet visible={visible && page === 'create'} flow={flow} subtitle={onHost} />
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  gap: { height: spacing.lg }
}))
