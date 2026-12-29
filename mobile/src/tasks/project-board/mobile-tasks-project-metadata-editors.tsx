import type { ProjectRowSheetModel } from './project-row-sheet-model'
import { SHOW_MOBILE_PROJECT_METADATA_EDITORS } from '../task-list/mobile-tasks-options'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import { View, Text, ActivityIndicator, Pressable } from 'react-native'
import { pressedStyle } from '../../theme/mobile-theme'
import { Check } from 'lucide-react-native'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TextField } from '../../components/composer-input/TextField'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'

export function renderMobileTasksProjectLabelsEditor(model: ProjectRowSheetModel) {
  const {
    colors,
    styles,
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
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectMetadataEditors.labels', 'Labels')}
        </Text>
        <Text style={styles.detailSectionMeta}>
          {(projectRowDetail?.provider === 'github'
            ? projectRowDetail.labels
            : projectRowItem.content.labels.map((label) => label.name)
          ).length || t('tasks.projectMetadataEditors.none', 'None')}
        </Text>
      </View>
      {projectLabelsLoading ? (
        <View style={styles.detailLoadingInline}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Text style={styles.detailMuted}>
            {t('tasks.projectMetadataEditors.loadingLabels', 'Loading labels...')}
          </Text>
        </View>
      ) : projectLabelsError ? (
        <Text style={styles.detailError}>{projectLabelsError}</Text>
      ) : projectAvailableLabels.length === 0 ? (
        <Text style={styles.detailMuted}>
          {t('tasks.projectMetadataEditors.noLabels', 'No labels in this repository.')}
        </Text>
      ) : (
        <View style={styles.chipRow}>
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
              <Pressable
                key={label}
                style={({ pressed }) => [
                  styles.detailChip,
                  selected ? styles.detailChipSelected : undefined,
                  pressed && pressedStyle
                ]}
                disabled={projectMutating}
                onPress={() =>
                  void mutateProjectRowMetadata(
                    projectRowItem,
                    selected ? { removeLabels: [label] } : { addLabels: [label] }
                  )
                }
              >
                <View style={styles.issueTypeChipContent}>
                  {selected ? <Check size={12} color={colors.accentBlue} /> : null}
                  <Text style={styles.detailChipText}>{label}</Text>
                </View>
              </Pressable>
            )
          })}
        </View>
      )}
    </View>
  ) : null
}

export function renderMobileTasksProjectAssigneesEditor(model: ProjectRowSheetModel) {
  const {
    colors,
    styles,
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
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectMetadataEditors.assignees', 'Assignees')}
        </Text>
        <Text style={styles.detailSectionMeta}>
          {(projectRowDetail?.provider === 'github'
            ? projectRowDetail.assignees
            : projectRowItem.content.assignees.map((assignee) => assignee.login)
          ).length || t('tasks.projectMetadataEditors.none', 'None')}
        </Text>
      </View>
      {projectAssignableUsersLoading ? (
        <View style={styles.detailLoadingInline}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Text style={styles.detailMuted}>
            {t('tasks.projectMetadataEditors.loadingAssignees', 'Loading assignees...')}
          </Text>
        </View>
      ) : projectAssignableUsersError ? (
        <Text style={styles.detailError}>{projectAssignableUsersError}</Text>
      ) : projectAssignableUsers.length === 0 ? (
        <Text style={styles.detailMuted}>
          {t(
            'tasks.projectMetadataEditors.noAssignableUsers',
            'No assignable users found for this repository.'
          )}
        </Text>
      ) : (
        <View style={styles.chipRow}>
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
              <Pressable
                key={user.login}
                style={({ pressed }) => [
                  styles.detailChip,
                  selected ? styles.detailChipSelected : undefined,
                  pressed && pressedStyle
                ]}
                disabled={projectMutating}
                onPress={() =>
                  void mutateProjectRowMetadata(
                    projectRowItem,
                    selected ? { removeAssignees: [user.login] } : { addAssignees: [user.login] }
                  )
                }
              >
                <View style={styles.issueTypeChipContent}>
                  {selected ? <Check size={12} color={colors.accentBlue} /> : null}
                  <Text style={styles.detailChipText}>{user.login}</Text>
                </View>
              </Pressable>
            )
          })}
        </View>
      )}
    </View>
  ) : null
}

export function renderMobileTasksProjectIssueMetadata(model: ProjectRowSheetModel) {
  const {
    styles,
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
  // Board rows carry the text of draft issues only; null means it has not been read.
  const loadedBody = projectRowDetail?.provider === 'github' ? projectRowDetail.body : null
  const shownBody = projectRowType(projectRowItem) ? loadedBody : projectBodyDraft
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowType(projectRowItem) ? (
    <>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectMetadataEditors.title', 'Title')}
        </Text>
        <TextField
          value={projectTitleDraft}
          onChangeText={setProjectTitleDraft}
          placeholder={t('tasks.projectMetadataEditors.title', 'Title')}
        />
        <Pressable
          style={({ pressed }) => [styles.inlineSaveButton, pressed && pressedStyle]}
          disabled={projectMutating || projectTitleDraft.trim() === projectRowItem.content.title}
          onPress={() =>
            void mutateProjectRowIssueOrPr(projectRowItem, {
              title: projectTitleDraft.trim()
            })
          }
        >
          <Text style={styles.inlineSaveText}>
            {t('tasks.projectMetadataEditors.saveTitle', 'Save title')}
          </Text>
        </Pressable>
      </View>
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectMetadataEditors.description', 'Description')}
        </Text>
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
      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectMetadataEditors.title', 'Title')}
        </Text>
        <Text style={styles.detailLine}>{projectRowItem.content.title}</Text>
      </View>
      {shownBody === null ? null : (
        <View style={styles.detailSection}>
          <Text style={styles.detailSectionTitle}>
            {t('tasks.projectMetadataEditors.description', 'Description')}
          </Text>
          <MobileMarkdown
            content={shownBody}
            autoLoadRemoteImages
            imageUrls={
              projectRowDetail?.provider === 'github' ? projectRowDetail.imageUrls : undefined
            }
            fallback={t('tasks.projectMetadataEditors.noDescription', 'No description.')}
          />
        </View>
      )}
    </>
  )
}
