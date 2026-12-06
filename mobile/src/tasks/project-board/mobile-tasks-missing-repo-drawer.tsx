import { View } from '../../ui/primitives'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { SheetTitleBlock } from '../item-detail/mobile-tasks-detail-parts'
import { Copy, ExternalLink, FolderOpen, GitBranch } from 'lucide-react-native'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { openExternalLink } from '../../platform/external-links/external-link'
import {
  AddProjectView,
  addProjectViewBusy,
  addProjectViewFills
} from '../../project-admission/AddProjectView'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'
import type { MobileTasksAddProject } from './use-mobile-tasks-add-project'

// "Repository not in Orca" for a GitHub Project item: clone it or pick its folder, as views of this one drawer.
export function renderMobileTasksProjectMissingRepoDrawer(
  model: ConnectionPresentationModel,
  addProject: MobileTasksAddProject
) {
  const {
    t,
    copiedLinkKey,
    copyTextToClipboard,
    projectRepoNotInOrca,
    setProjectRepoNotInOrca,
    taskUiReady
  } = model
  // Only an item whose repository is known can be cloned or matched to a folder; older hosts can't add one.
  const addHere = projectRepoNotInOrca?.row ? addProject.hostLabel : null
  const adding = addProject.flow.page !== null
  const fills = addProjectViewFills(addProject.flow.page)
  return (
    <BottomDrawer
      visible={taskUiReady && (projectRepoNotInOrca != null || adding)}
      onClose={() => {
        setProjectRepoNotInOrca(null)
        if (adding) {
          addProject.flow.exit()
        }
      }}
      // Layer above the project detail rendered later in the shared host.
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
      // Clone and Choose its folder are this drawer's own views, never a sheet over it.
      dismissible={!addProjectViewBusy(addProject.flow)}
      fillAvailable={fills}
      contentScrollable={!fills}
      dragContentToDismiss={!fills}
    >
      {adding ? (
        <AddProjectView flow={addProject.flow} />
      ) : projectRepoNotInOrca ? (
        // BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out.
        <View className="-mx-4">
          {addHere ? (
            <>
              <SheetTitleBlock
                title={t('tasks.projectDetailDrawer.notInOrca', 'Not in Orca')}
                subtitle={`${projectRepoNotInOrca.owner}/${projectRepoNotInOrca.repo}`}
              />
              <ListSection variant="plain">
                <ListRow
                  key="clone"
                  title={t('tasks.projectDetailDrawer.cloneTo', 'Clone to {{host}}', {
                    host: addHere
                  })}
                  leading={{ kind: 'icon', icon: GitBranch }}
                  onPress={() => addProject.start('clone')}
                />
                <ListRow
                  key="folder"
                  title={t('tasks.projectDetailDrawer.chooseItsFolder', 'Choose its folder…')}
                  leading={{ kind: 'icon', icon: FolderOpen }}
                  onPress={() => addProject.start('folder')}
                />
              </ListSection>
              <View className="h-4" />
            </>
          ) : (
            <SheetTitleBlock
              title={t('tasks.projectDetailDrawer.repositoryNotInOrca', 'Repository not in Orca')}
              subtitle={t(
                'tasks.projectDetailDrawer.addRepositoryFromDesktop',
                '{{repository}} is not added to Orca. Add this repository from the desktop app, then refresh mobile Tasks.',
                { repository: `${projectRepoNotInOrca.owner}/${projectRepoNotInOrca.repo}` }
              )}
            />
          )}

          <ListSection variant="plain">
            {projectRepoNotInOrca.url ? (
              <ListRow
                key="open"
                title={t('tasks.projectDetailDrawer.openInGitHub', 'Open in GitHub')}
                leading={{ kind: 'icon', icon: ExternalLink }}
                onPress={() => {
                  if (projectRepoNotInOrca.url) {
                    void openExternalLink(projectRepoNotInOrca.url)
                  }
                }}
              />
            ) : null}
            <ListRow
              key="copy"
              title={
                copiedLinkKey ===
                `project-repo:${projectRepoNotInOrca.owner}/${projectRepoNotInOrca.repo}`
                  ? t('common.copied', 'Copied')
                  : t('tasks.projectDetailDrawer.copyRepository', 'Copy repository')
              }
              leading={{ kind: 'icon', icon: Copy }}
              onPress={() =>
                void copyTextToClipboard(
                  `project-repo:${projectRepoNotInOrca.owner}/${projectRepoNotInOrca.repo}`,
                  `${projectRepoNotInOrca.owner}/${projectRepoNotInOrca.repo}`
                )
              }
            />
          </ListSection>
        </View>
      ) : null}
    </BottomDrawer>
  )
}
