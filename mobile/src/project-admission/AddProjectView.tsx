// Add project's views, shown as the content of the drawer that opened them (New workspace's, or Tasks' Not in
// Orca): choose a way, then a folder on the computer, a clone, or a new repo. Never a sheet over that drawer.
import { View } from 'react-native'
import { WifiOff } from 'lucide-react-native'
import { PushLevels } from '../components/bottom-drawer/BottomDrawer'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { middleClipName } from '../components/list/MiddleClippedText'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SheetFillPage } from '../components/nav-bar/sheet-page-scroll'
import { HostFolderBrowserPage, type HostFolder } from '../host-folders/HostFolderBrowserPage'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { AddProjectChoices } from './AddProjectChoices'
import { CloneRepositoryView, NewRepositoryView } from './AddProjectFormViews'
import type { AddProjectPage } from './add-project-flow-types'
import type { AddProjectFlow } from './use-add-project-flow'

const PAGE_DEPTH: Record<AddProjectPage, number> = {
  choose: 0,
  folder: 1,
  clone: 1,
  create: 1,
  cloneInto: 2,
  createIn: 2
}

/** True while an add or create is being sent. */
export function addProjectViewBusy<Tag>(flow: AddProjectFlow<Tag>): boolean {
  return flow.folder.adding || flow.createForm.creating
}

/** True while the drawer must not be swiped away; Back still leaves typed text. */
export function addProjectViewHeld<Tag>(flow: AddProjectFlow<Tag>): boolean {
  return addProjectViewBusy(flow) || flow.hasTyped
}

export function AddProjectView<Tag>({ flow }: { flow: AddProjectFlow<Tag> }) {
  const { page } = flow
  return page === null ? null : (
    <PushLevels level={page} depth={PAGE_DEPTH[page]}>
      <AddProjectPageView flow={flow} page={page} />
    </PushLevels>
  )
}

function AddProjectPageView<Tag>({
  flow,
  page
}: {
  flow: AddProjectFlow<Tag>
  page: AddProjectPage
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { host } = flow

  if (!host) {
    // The chosen computer dropped out: say so and offer the way out, never another computer's views.
    return (
      <>
        <SheetHeader
          title={t('projectAdmission.addProject', 'Add project')}
          onBack={{ label: t('common.back', 'Back'), onPress: flow.exit }}
        />
        <MobileStateView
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
  if (page !== 'choose') {
    const addLabel = (folder: HostFolder) => {
      const name = middleClipName(folder.baseName)
      return folder.isGitRepo
        ? t('projectAdmission.addRepo', 'Add “{{name}}”', { name })
        : t('projectAdmission.addAsFolder', 'Add “{{name}}” as a folder', { name })
    }
    return (
      <SheetFillPage>
        <HostFolderBrowserPage
          // A new host starts a fresh browse.
          key={host.key}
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
      </SheetFillPage>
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
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  gap: { height: spacing.lg }
}))
