import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { SHOW_MOBILE_DETAIL_METADATA_EDITORS } from '../task-list/mobile-tasks-options'
import { splitCommaList } from './mobile-tasks-reviewer-linear'
import { TextField } from '../../ui/components/TextField'
import { Button } from '../../ui/components/Button'
import { View } from '../../ui/primitives'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import { TasksErrorText } from './mobile-tasks-error-text'
import {
  DetailChipRow,
  DetailLoading,
  DetailMutedText,
  DetailSectionBody,
  DetailToggleChip
} from './mobile-tasks-detail-parts'

export function renderMobileTasksItemFieldEditors(model: ConnectionPresentationModel) {
  const {
    actionItem,
    detailPayload,
    itemAddAssigneesDraft,
    itemAddLabelsDraft,
    itemAssignableUsers,
    itemAssignableUsersError,
    itemAssignableUsersLoading,
    itemAvailableLabels,
    itemLabelsError,
    itemLabelsLoading,
    itemRemoveAssigneesDraft,
    itemRemoveLabelsDraft,
    itemTitleDraft,
    mutatingStatus,
    setItemAddAssigneesDraft,
    setItemAddLabelsDraft,
    setItemRemoveAssigneesDraft,
    setItemRemoveLabelsDraft,
    setItemTitleDraft,
    updateGitHubIssueMetadata,
    updateGitHubPullRequestMetadata,
    updateGitLabIssueMetadata,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_METADATA_EDITORS &&
    ((actionItem.provider === 'github' &&
      detailPayload.provider === 'github' &&
      (actionItem.source.type === 'issue' || actionItem.source.type === 'pr')) ||
      (actionItem.provider === 'gitlab' &&
        (actionItem.source.type === 'issue' || actionItem.source.type === 'mr') &&
        detailPayload.provider === 'gitlab')) ? (
    <>
      <MobileTaskListHeader title={t('tasks.itemFieldEditors.title', 'Title')} first={false} />
      <DetailSectionBody>
        <TextField
          value={itemTitleDraft}
          onChangeText={setItemTitleDraft}
          label={t('tasks.itemFieldEditors.title', 'Title')}
        />
        <View className="items-start">
          <Button
            size="sm"
            variant="secondary"
            label={t('tasks.itemFieldEditors.saveTitle', 'Save title')}
            disabled={
              mutatingStatus ||
              itemTitleDraft.trim().length === 0 ||
              itemTitleDraft.trim() === actionItem.title
            }
            onPress={() => {
              if (actionItem.provider === 'github' && actionItem.source.type === 'pr') {
                void updateGitHubPullRequestMetadata(actionItem, {
                  title: itemTitleDraft.trim()
                })
                return
              }
              if (actionItem.provider === 'github') {
                void updateGitHubIssueMetadata(actionItem, {
                  title: itemTitleDraft.trim()
                })
                return
              }
              if (actionItem.provider === 'gitlab') {
                void updateGitLabIssueMetadata(actionItem, {
                  title: itemTitleDraft.trim()
                })
              }
            }}
          />
        </View>
      </DetailSectionBody>

      <MobileTaskListHeader
        first={false}
        title={t('tasks.itemFieldEditors.labels', 'Labels')}
        trailing={String(detailPayload.labels.length || t('tasks.itemFieldEditors.none', 'None'))}
      />
      <DetailSectionBody>
        {actionItem.provider === 'github' ? (
          itemLabelsLoading ? (
            <DetailLoading label={t('tasks.itemFieldEditors.loadingLabels', 'Loading labels...')} />
          ) : itemLabelsError ? (
            <TasksErrorText model={model} message={itemLabelsError} />
          ) : itemAvailableLabels.length === 0 ? (
            <DetailMutedText>
              {t('tasks.itemFieldEditors.noLabels', 'No labels in this repository.')}
            </DetailMutedText>
          ) : (
            <DetailChipRow>
              {[...new Set([...itemAvailableLabels, ...detailPayload.labels])].map((label) => {
                const selected = detailPayload.labels.includes(label)
                return (
                  <DetailToggleChip
                    key={label}
                    label={label}
                    selected={selected}
                    disabled={mutatingStatus}
                    onPress={() =>
                      void updateGitHubIssueMetadata(
                        actionItem,
                        selected ? { removeLabels: [label] } : { addLabels: [label] }
                      )
                    }
                  />
                )
              })}
            </DetailChipRow>
          )
        ) : (
          <>
            <TextField
              value={itemAddLabelsDraft}
              onChangeText={setItemAddLabelsDraft}
              label={t('tasks.itemFieldEditors.addLabels', 'Add labels, comma separated')}
              autoCapitalize="none"
            />
            <TextField
              value={itemRemoveLabelsDraft}
              onChangeText={setItemRemoveLabelsDraft}
              label={t('tasks.itemFieldEditors.removeLabels', 'Remove labels, comma separated')}
              autoCapitalize="none"
            />
            <View className="items-start">
              <Button
                size="sm"
                variant="secondary"
                label={t('tasks.itemFieldEditors.updateLabels', 'Update labels')}
                disabled={
                  mutatingStatus ||
                  (splitCommaList(itemAddLabelsDraft).length === 0 &&
                    splitCommaList(itemRemoveLabelsDraft).length === 0)
                }
                onPress={() =>
                  void updateGitLabIssueMetadata(actionItem, {
                    addLabels: splitCommaList(itemAddLabelsDraft),
                    removeLabels: splitCommaList(itemRemoveLabelsDraft)
                  })
                }
              />
            </View>
          </>
        )}
      </DetailSectionBody>

      <MobileTaskListHeader
        first={false}
        title={t('tasks.itemFieldEditors.assignees', 'Assignees')}
        trailing={String(
          detailPayload.assignees.length || t('tasks.itemFieldEditors.none', 'None')
        )}
      />
      <DetailSectionBody>
        {actionItem.provider === 'github' ? (
          itemAssignableUsersLoading ? (
            <DetailLoading
              label={t('tasks.itemFieldEditors.loadingAssignees', 'Loading assignees...')}
            />
          ) : itemAssignableUsersError ? (
            <TasksErrorText model={model} message={itemAssignableUsersError} />
          ) : itemAssignableUsers.length === 0 ? (
            <DetailMutedText>
              {t(
                'tasks.itemFieldEditors.noAssignableUsers',
                'No assignable users found for this repository.'
              )}
            </DetailMutedText>
          ) : (
            <DetailChipRow>
              {[
                ...new Map(
                  [
                    ...itemAssignableUsers,
                    ...detailPayload.assignees.map((login) => ({
                      login,
                      name: null,
                      avatarUrl: null
                    }))
                  ].map((user) => [user.login, user])
                ).values()
              ].map((user) => {
                const selected = detailPayload.assignees.includes(user.login)
                return (
                  <DetailToggleChip
                    key={user.login}
                    label={user.login}
                    selected={selected}
                    disabled={mutatingStatus}
                    onPress={() =>
                      void updateGitHubIssueMetadata(
                        actionItem,
                        selected
                          ? { removeAssignees: [user.login] }
                          : { addAssignees: [user.login] }
                      )
                    }
                  />
                )
              })}
            </DetailChipRow>
          )
        ) : actionItem.source.type === 'issue' ? (
          <>
            <TextField
              value={itemAddAssigneesDraft}
              onChangeText={setItemAddAssigneesDraft}
              label={t('tasks.itemFieldEditors.addUsernames', 'Add usernames, comma separated')}
              autoCapitalize="none"
            />
            <TextField
              value={itemRemoveAssigneesDraft}
              onChangeText={setItemRemoveAssigneesDraft}
              label={t(
                'tasks.itemFieldEditors.removeUsernames',
                'Remove usernames, comma separated'
              )}
              autoCapitalize="none"
            />
            <View className="items-start">
              <Button
                size="sm"
                variant="secondary"
                label={t('tasks.itemFieldEditors.updateAssignees', 'Update assignees')}
                disabled={
                  mutatingStatus ||
                  (splitCommaList(itemAddAssigneesDraft).length === 0 &&
                    splitCommaList(itemRemoveAssigneesDraft).length === 0)
                }
                onPress={() =>
                  void updateGitLabIssueMetadata(actionItem, {
                    addAssignees: splitCommaList(itemAddAssigneesDraft),
                    removeAssignees: splitCommaList(itemRemoveAssigneesDraft)
                  })
                }
              />
            </View>
          </>
        ) : null}
      </DetailSectionBody>
    </>
  ) : null
}
