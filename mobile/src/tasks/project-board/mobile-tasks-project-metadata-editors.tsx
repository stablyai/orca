import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { SHOW_MOBILE_PROJECT_METADATA_EDITORS } from '../task-list/mobile-tasks-options'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TextField } from '../../ui/components/TextField'
import { Button } from '../../ui/components/Button'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import {
  DetailChipRow,
  DetailErrorText,
  DetailLoading,
  DetailMutedText,
  DetailToggleChip
} from '../item-detail/mobile-tasks-detail-parts'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'

export function renderMobileTasksProjectLabelsEditor(model: ConnectionPresentationModel) {
  const {
    t,
    mutateProjectRowMetadata,
    projectAvailableLabels,
    projectLabelsError,
    projectLabelsLoading,
    projectMutating,
    projectRowDetail,
    projectRowItem
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <View className="gap-2">
      <View className="-mx-4">
        <MobileTaskListHeader
          first={false}
          title={t('tasks.projectMetadataEditors.labels', 'Labels')}
          trailing={String(
            (projectRowDetail?.provider === 'github'
              ? projectRowDetail.labels
              : projectRowItem.content.labels.map((label) => label.name)
            ).length || t('tasks.projectMetadataEditors.none', 'None')
          )}
        />
      </View>
      {projectLabelsLoading ? (
        <DetailLoading
          label={t('tasks.projectMetadataEditors.loadingLabels', 'Loading labels...')}
        />
      ) : projectLabelsError ? (
        <DetailErrorText>{projectLabelsError}</DetailErrorText>
      ) : projectAvailableLabels.length === 0 ? (
        <DetailMutedText>
          {t('tasks.projectMetadataEditors.noLabels', 'No labels in this repository.')}
        </DetailMutedText>
      ) : (
        <DetailChipRow>
          {[
            ...new Set([
              ...projectAvailableLabels,
              ...(projectRowDetail?.provider === 'github'
                ? projectRowDetail.labels
                : projectRowItem.content.labels.map((label) => label.name))
            ])
          ].map((label) => {
            const selected = (
              projectRowDetail?.provider === 'github'
                ? projectRowDetail.labels
                : projectRowItem.content.labels.map((entry) => entry.name)
            ).includes(label)
            return (
              <DetailToggleChip
                key={label}
                label={label}
                selected={selected}
                disabled={projectMutating}
                onPress={() =>
                  void mutateProjectRowMetadata(
                    projectRowItem,
                    selected ? { removeLabels: [label] } : { addLabels: [label] }
                  )
                }
              />
            )
          })}
        </DetailChipRow>
      )}
    </View>
  ) : null
}

export function renderMobileTasksProjectAssigneesEditor(model: ConnectionPresentationModel) {
  const {
    t,
    mutateProjectRowMetadata,
    projectAssignableUsers,
    projectAssignableUsersError,
    projectAssignableUsersLoading,
    projectMutating,
    projectRowDetail,
    projectRowItem
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <View className="gap-2">
      <View className="-mx-4">
        <MobileTaskListHeader
          first={false}
          title={t('tasks.projectMetadataEditors.assignees', 'Assignees')}
          trailing={String(
            (projectRowDetail?.provider === 'github'
              ? projectRowDetail.assignees
              : projectRowItem.content.assignees.map((assignee) => assignee.login)
            ).length || t('tasks.projectMetadataEditors.none', 'None')
          )}
        />
      </View>
      {projectAssignableUsersLoading ? (
        <DetailLoading
          label={t('tasks.projectMetadataEditors.loadingAssignees', 'Loading assignees...')}
        />
      ) : projectAssignableUsersError ? (
        <DetailErrorText>{projectAssignableUsersError}</DetailErrorText>
      ) : projectAssignableUsers.length === 0 ? (
        <DetailMutedText>
          {t(
            'tasks.projectMetadataEditors.noAssignableUsers',
            'No assignable users found for this repository.'
          )}
        </DetailMutedText>
      ) : (
        <DetailChipRow>
          {[
            ...new Map(
              [
                ...projectAssignableUsers,
                ...projectRowItem.content.assignees,
                ...(projectRowDetail?.provider === 'github'
                  ? projectRowDetail.assignees.map((login) => ({
                      login,
                      name: null,
                      avatarUrl: null
                    }))
                  : [])
              ].map((user) => [user.login, user])
            ).values()
          ].map((user) => {
            const selected = (
              projectRowDetail?.provider === 'github'
                ? projectRowDetail.assignees
                : projectRowItem.content.assignees.map((assignee) => assignee.login)
            ).includes(user.login)
            return (
              <DetailToggleChip
                key={user.login}
                label={user.login}
                selected={selected}
                disabled={projectMutating}
                onPress={() =>
                  void mutateProjectRowMetadata(
                    projectRowItem,
                    selected ? { removeAssignees: [user.login] } : { addAssignees: [user.login] }
                  )
                }
              />
            )
          })}
        </DetailChipRow>
      )}
    </View>
  ) : null
}

export function renderMobileTasksProjectIssueMetadata(model: ConnectionPresentationModel) {
  const {
    t,
    mutateProjectRowIssueOrPr,
    projectBodyDraft,
    projectMutating,
    projectRowDetail,
    projectRowItem,
    projectTitleDraft,
    setProjectBodyDraft,
    setProjectTitleDraft
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <>
      <View className="gap-2">
        <View className="-mx-4">
          <MobileTaskListHeader
            first={false}
            title={t('tasks.projectMetadataEditors.title', 'Title')}
          />
        </View>
        <TextField
          value={projectTitleDraft}
          onChangeText={setProjectTitleDraft}
          label={t('tasks.projectMetadataEditors.title', 'Title')}
        />
        <View className="items-start">
          <Button
            size="sm"
            variant="secondary"
            label={t('tasks.projectMetadataEditors.saveTitle', 'Save title')}
            disabled={projectMutating || projectTitleDraft.trim() === projectRowItem.content.title}
            onPress={() =>
              void mutateProjectRowIssueOrPr(projectRowItem, {
                title: projectTitleDraft.trim()
              })
            }
          />
        </View>
      </View>
      <View className="gap-2">
        <View className="-mx-4">
          <MobileTaskListHeader
            first={false}
            title={t('tasks.projectMetadataEditors.description', 'Description')}
          />
        </View>
        <MessageBox
          value={projectBodyDraft}
          onChangeText={setProjectBodyDraft}
          placeholder={t('tasks.projectMetadataEditors.description', 'Description')}
          canSend={
            !projectMutating &&
            projectBodyDraft !==
              (projectRowDetail?.provider === 'github'
                ? projectRowDetail.body
                : (projectRowItem.content.body ?? ''))
          }
          sendAccessibilityLabel={t(
            'tasks.projectMetadataEditors.saveDescription',
            'Save description'
          )}
          onSend={() =>
            void mutateProjectRowIssueOrPr(projectRowItem, {
              body: projectBodyDraft
            })
          }
        />
        <MobileMarkdown
          content={projectBodyDraft}
          autoLoadRemoteImages
          fallback={t('tasks.projectMetadataEditors.noDescription', 'No description.')}
        />
      </View>
    </>
  ) : (
    <>
      <View className="gap-2">
        <View className="-mx-4">
          <MobileTaskListHeader
            first={false}
            title={t('tasks.projectMetadataEditors.title', 'Title')}
          />
        </View>
        <Text>{projectRowItem.content.title}</Text>
      </View>
      <View className="gap-2">
        <View className="-mx-4">
          <MobileTaskListHeader
            first={false}
            title={t('tasks.projectMetadataEditors.description', 'Description')}
          />
        </View>
        <MobileMarkdown
          content={projectBodyDraft}
          autoLoadRemoteImages
          fallback={t('tasks.projectMetadataEditors.noDescription', 'No description.')}
        />
      </View>
    </>
  )
}
