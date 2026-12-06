import type { ReactNode } from 'react'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { TextField } from '../../ui/components/TextField'
import { SearchField } from '../../ui/components/SearchField'
import { Banner } from '../../ui/components/Banner'
import { Button } from '../../ui/components/Button'
import { Spinner } from '../../ui/components/Progress'
import { SheetHeader } from '../../ui/components/sheet-header'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import {
  githubProjectIdentityKey as githubProjectKey,
  toGitHubProjectIdentity,
  type GitHubProjectIdentity as GitHubProjectRef
} from '../../../../src/shared/github/projects/project-identity'
import { PickerModal } from '../../components/sheets/PickerModal'
import {
  PROJECT_VIEW_DEFAULT_SORT,
  TASK_SECONDARY_DRAWER_Z_INDEX
} from '../task-list/mobile-tasks-options'

export function renderMobileTasksGitHubProjectPicker(model: ConnectionPresentationModel) {
  const { setShowGitHubProjectPicker, showGitHubProjectPicker, t, taskUiReady } = model
  return (
    <BottomDrawer
      visible={taskUiReady && showGitHubProjectPicker}
      onClose={() => setShowGitHubProjectPicker(false)}
    >
      {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
      <View className="-mx-4">
        <SheetHeader
          kind="picker"
          title={t('tasks.githubProjectPickers.title', 'GitHub Projects')}
          closeLabel={t('common.close', 'Close')}
          onClose={() => setShowGitHubProjectPicker(false)}
        />
        <Text variant="footnote" tone="muted" className="px-4 pb-2">
          {t('tasks.githubProjectPickers.subtitle', 'Choose a project view for the Tasks page.')}
        </Text>
        {renderMobileTasksGitHubProjectPickerBody(model, () => setShowGitHubProjectPicker(false))}
      </View>
    </BottomDrawer>
  )
}

/** Search, add by URL, and the pinned, recent and browsable projects; `onPicked` leaves the picker. */
export function renderMobileTasksGitHubProjectPickerBody(
  model: ConnectionPresentationModel,
  onPicked: () => void
) {
  const {
    activeGitHubProject,
    browseGitHubProjects,
    githubProjectError,
    githubProjectLoading,
    githubProjectPartialFailures,
    githubProjectPasteBusy,
    githubProjectPasteError,
    githubProjectPasteInput,
    githubProjectPickerSearch,
    githubProjectSettings,
    githubProjects,
    loadGitHubProjects,
    persistGitHubProjectSettings,
    pinnedGitHubProjects,
    recentGitHubProjects,
    resolveGitHubProjectFromInput,
    selectGitHubProject,
    setGithubProjectError,
    setGithubProjectPasteError,
    setGithubProjectPasteInput,
    setGithubProjectPickerSearch,
    t
  } = model
  const count = githubProjectPartialFailures.length
  const isActiveProject = (project: GitHubProjectRef) =>
    activeGitHubProject !== null &&
    githubProjectKey(activeGitHubProject) === githubProjectKey(project)
  const inlineAction = (label: string, run: () => void) => (
    <Button size="sm" variant="secondary" label={label} onPress={run} />
  )
  const projectRow = (key: string, project: GitHubProjectRef, title: string, action: ReactNode) => (
    <ListRow
      key={key}
      title={title}
      subtitle={`${project.owner} · #${project.number}`}
      trailing={action}
      selected={isActiveProject(project)}
      onPress={() => {
        onPicked()
        void selectGitHubProject(project)
      }}
    />
  )
  return (
    <>
      <SearchField
        value={githubProjectPickerSearch}
        onChangeText={setGithubProjectPickerSearch}
        placeholder={t('tasks.githubProjectPickers.searchProjects', 'Search projects')}
        clearAccessibilityLabel={t('common.noMatch.clearSearch', 'Clear search')}
      />
      <View className="gap-2 px-4 pb-2">
        <View className="flex-row items-end gap-2">
          <TextField
            className="flex-1"
            label={t('tasks.githubProjectPickers.addPlaceholder', 'Add by URL or owner/number')}
            value={githubProjectPasteInput}
            onChangeText={(next) => {
              setGithubProjectPasteInput(next)
              setGithubProjectPasteError('')
            }}
            onSubmitEditing={() => void resolveGitHubProjectFromInput()}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button
            variant="secondary"
            label={t('tasks.githubProjectPickers.add', 'Add')}
            loading={githubProjectPasteBusy}
            loadingLabel={t('tasks.githubProjectPickers.adding', 'Adding...')}
            disabled={githubProjectPasteInput.trim().length === 0}
            onPress={() => void resolveGitHubProjectFromInput()}
          />
        </View>
        {githubProjectPasteError ? (
          <Text variant="footnote" tone="danger">
            {githubProjectPasteError}
          </Text>
        ) : null}
        {githubProjectError ? (
          <Text variant="footnote" tone="danger">
            {githubProjectError}
          </Text>
        ) : null}
      </View>

      {githubProjectPartialFailures.length > 0 ? (
        <Banner
          tone="warning"
          className="mx-4 mb-2"
          title={
            githubProjectPartialFailures.length === 1 &&
            githubProjectPartialFailures[0]!.owner !== '*'
              ? t(
                  'tasks.githubProjectPickers.ownerLoadFailed',
                  "Couldn't load projects from {{owner}}.",
                  {
                    owner: githubProjectPartialFailures[0]!.owner
                  }
                )
              : t(
                  'tasks.githubProjectPickers.organizationsLoadFailed',
                  "Some organizations didn't load ({{count}}).",
                  { count }
                )
          }
          body={`${t(
            'tasks.githubProjectPickers.addByUrlHint',
            'Use Add by URL to reach missing projects.'
          )}\n${githubProjectPartialFailures
            .map(({ owner, message }) =>
              owner === '*'
                ? t('tasks.githubProjectPickers.organizationsError', 'orgs: {{message}}', {
                    message
                  })
                : `${owner}: ${message}`
            )
            .join(' · ')}`}
        />
      ) : null}

      {githubProjectLoading && githubProjects.length === 0 ? (
        <View className="items-center py-4">
          <Spinner />
        </View>
      ) : githubProjects.length === 0 &&
        pinnedGitHubProjects.length === 0 &&
        recentGitHubProjects.length === 0 ? (
        <ListSection variant="plain">
          <ListRow
            key="retry"
            title={t('tasks.githubProjectPickers.noProjects', 'No projects loaded')}
            subtitle={t('tasks.githubProjectPickers.retryHint', 'Tap to retry.')}
            onPress={() =>
              void loadGitHubProjects().catch((err) => {
                setGithubProjectError(
                  err instanceof Error
                    ? err.message
                    : t('tasks.githubProjectPickers.loadFailed', 'Failed to load projects')
                )
              })
            }
          />
        </ListSection>
      ) : (
        <>
          {pinnedGitHubProjects.length > 0 ? (
            <ListSection
              variant="plain"
              header={t('tasks.githubProjectPickers.pinned', 'Pinned')}
              first
            >
              {pinnedGitHubProjects.map((project) => {
                const key = githubProjectKey(project)
                return projectRow(
                  `pinned:${key}`,
                  project,
                  project.summary?.title ?? `#${project.number}`,
                  inlineAction(t('common.remove', 'Remove'), () =>
                    persistGitHubProjectSettings({
                      ...githubProjectSettings,
                      pinned: githubProjectSettings.pinned.filter(
                        (entry) => githubProjectKey(entry) !== key
                      )
                    })
                  )
                )
              })}
            </ListSection>
          ) : null}

          {recentGitHubProjects.length > 0 ? (
            <ListSection variant="plain" header={t('tasks.githubProjectPickers.recent', 'Recent')}>
              {recentGitHubProjects.map((project) => {
                const key = githubProjectKey(project)
                return projectRow(
                  `recent:${key}`,
                  project,
                  project.summary?.title ?? `#${project.number}`,
                  githubProjectSettings.lastViewByProject[key]?.viewId
                    ? inlineAction(t('tasks.githubProjectPickers.pin', 'Pin'), () =>
                        persistGitHubProjectSettings({
                          ...githubProjectSettings,
                          pinned: [
                            ...githubProjectSettings.pinned,
                            toGitHubProjectIdentity(project)
                          ].slice(0, 20)
                        })
                      )
                    : undefined
                )
              })}
            </ListSection>
          ) : null}

          <ListSection
            variant="plain"
            header={
              githubProjectLoading
                ? t('tasks.githubProjectPickers.browseLoading', 'Browse all (loading...)')
                : t('tasks.githubProjectPickers.browseAll', 'Browse all')
            }
          >
            {browseGitHubProjects.map((project) =>
              projectRow(`browse:${githubProjectKey(project)}`, project, project.title, undefined)
            )}
          </ListSection>
          {browseGitHubProjects.length === 0 ? (
            <Text variant="subhead" tone="muted" className="px-4 pb-4">
              {githubProjectPickerSearch.trim()
                ? t('tasks.githubProjectPickers.noMatches', 'No matching projects.')
                : t('tasks.githubProjectPickers.noMoreProjects', 'No more projects.')}
            </Text>
          ) : null}
        </>
      )}
    </>
  )
}

export function renderMobileTasksGitHubProjectViewPicker(model: ConnectionPresentationModel) {
  const { t } = model
  const pending = model.pendingGitHubProjectViewSelection
  return (
    <PickerModal
      visible={model.taskUiReady && model.showGitHubProjectViewPicker}
      title={
        pending
          ? t('tasks.githubProjectPickers.chooseView', 'Choose Project View')
          : t('tasks.githubProjectPickers.view', 'Project View')
      }
      options={model.githubProjectViewOptions}
      selected={pending ? '' : (model.activeGitHubProjectViewId ?? '')}
      onSelect={(viewId) => selectMobileTasksGitHubProjectView(model, viewId)}
      // Asked for from the Filter sheet's project page too, so it layers over that sheet.
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
      onClose={() => {
        model.setShowGitHubProjectViewPicker(false)
        if (pending) {
          model.setPendingGitHubProjectViewSelection(null)
        }
      }}
    />
  )
}

export function selectMobileTasksGitHubProjectView(
  model: ConnectionPresentationModel,
  viewId: string
) {
  const pending = model.pendingGitHubProjectViewSelection
  const view = (pending?.views ?? model.githubProjectViews).find(
    (candidate) => candidate.id === viewId
  )
  if (view && view.layout !== 'TABLE_LAYOUT') {
    model.setGithubProjectError(
      model.t(
        'tasks.githubProjectPickers.unsupportedLayout',
        "Orca doesn't support this GitHub Project layout yet."
      )
    )
    return
  }
  if (pending) {
    model.commitGitHubProjectView(pending.project, viewId, pending.views)
    model.setPendingGitHubProjectViewSelection(null)
    return
  }
  if (!model.activeGitHubProject || !model.activeGitHubProjectKey) {
    return
  }
  model.commitGitHubProjectView(model.activeGitHubProject, viewId)
}

// Picking the active field again flips it to descending, then back to the view's own order.
export function cycleMobileTasksGitHubProjectSort(
  model: ConnectionPresentationModel,
  fieldId: string
) {
  if (fieldId === PROJECT_VIEW_DEFAULT_SORT) {
    model.setGithubProjectSortOverride(null)
    return
  }
  model.setGithubProjectSortOverride((current) => {
    if (!current || current.fieldId !== fieldId) {
      return { fieldId, direction: 'ASC' }
    }
    if (current.direction === 'ASC') {
      return { fieldId, direction: 'DESC' }
    }
    return null
  })
}
