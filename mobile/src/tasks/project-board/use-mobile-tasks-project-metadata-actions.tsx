import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { ProjectThreadReplyActionsModel } from './use-mobile-tasks-project-thread-reply-actions'
import { useCallback } from 'react'
import type {
  GitHubIssueType,
  GitHubProjectField,
  GitHubProjectFieldMutationValue,
  GitHubProjectRow
} from '../mobile-tasks-view-state-types'
import { optimisticProjectFieldValue } from './mobile-tasks-project-fields'
import { projectRowType, splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import {
  githubProjectFieldClear,
  githubProjectFieldUpdate,
  githubProjectIssueTypeUpdate,
  githubProjectIssueUpdate
} from './mobile-task-project-board-operations'
import { projectRowTaskItem, useProjectBoardTaskSync } from './use-project-board-task-sync'

export function useMobileTasksProjectMetadataActions(model: ProjectThreadReplyActionsModel) {
  const {
    activeGitHubProjectHost,
    client,
    findProjectRowRepo,
    githubProjectTable,
    isProjectRowOpen,
    patchOpenProjectRowDetail,
    projectMutating,
    reportProjectRowError,
    setGithubProjectTable,
    setProjectFieldDrafts,
    setProjectMutating,
    setProjectRowDetailError,
    setProjectRowItem
  } = model
  const captureProjectBoardTaskSync = useProjectBoardTaskSync(model)
  const mutateProjectRowMetadata = useCallback(
    async (
      row: GitHubProjectRow,
      updates: {
        addLabels?: string[]
        removeLabels?: string[]
        addAssignees?: string[]
        removeAssignees?: string[]
      }
    ): Promise<void> => {
      if (!client || projectMutating) {
        return
      }
      const slug = splitRepositorySlug(row.content.repository)
      if (!slug || !row.content.number) {
        setProjectRowDetailError(
          translate(
            'tasks.projectBoard.itemNotEditableOnMobile',
            'This project item cannot be edited from mobile.'
          )
        )
        return
      }
      const syncTaskLists = captureProjectBoardTaskSync()
      setProjectMutating(true)
      try {
        const reply = await githubProjectIssueUpdate.request(
          client,
          {
            owner: slug.owner,
            repo: slug.repo,
            host: activeGitHubProjectHost,
            number: row.content.number,
            updates
          },
          { timeoutMs: 30_000 }
        )
        const result = githubProjectIssueUpdate.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error?.message ??
              translate('tasks.projectBoard.updateGitHubItemFailed', 'Failed to update GitHub item')
          )
        }
        const type = projectRowType(row)
        const mutatedItem = type
          ? projectRowTaskItem(
              row,
              findProjectRowRepo(row, activeGitHubProjectHost),
              type,
              activeGitHubProjectHost
            )
          : undefined
        syncTaskLists(mutatedItem ? { mutatedItem } : undefined)
        const applyContentUpdate = (candidate: GitHubProjectRow): GitHubProjectRow => {
          const labels = new Map(candidate.content.labels.map((label) => [label.name, label]))
          for (const label of updates.addLabels ?? []) {
            if (!labels.has(label)) {
              labels.set(label, { name: label, color: '808080' })
            }
          }
          for (const label of updates.removeLabels ?? []) {
            labels.delete(label)
          }
          const assignees = new Map(
            candidate.content.assignees.map((assignee) => [assignee.login, assignee])
          )
          for (const login of updates.addAssignees ?? []) {
            if (!assignees.has(login)) {
              assignees.set(login, { login, name: null })
            }
          }
          for (const login of updates.removeAssignees ?? []) {
            assignees.delete(login)
          }
          return {
            ...candidate,
            content: {
              ...candidate.content,
              labels: [...labels.values()],
              assignees: [...assignees.values()]
            }
          }
        }
        setProjectRowItem((current) =>
          current && current.id === row.id ? applyContentUpdate(current) : current
        )
        setGithubProjectTable((table) =>
          table
            ? {
                ...table,
                rows: table.rows.map((candidate) =>
                  candidate.id === row.id ? applyContentUpdate(candidate) : candidate
                )
              }
            : table
        )
        patchOpenProjectRowDetail(row, (detail) => ({
          ...detail,
          labels: [
            ...new Set([
              ...detail.labels.filter((label) => !(updates.removeLabels ?? []).includes(label)),
              ...(updates.addLabels ?? [])
            ])
          ],
          assignees: [
            ...new Set([
              ...detail.assignees.filter(
                (login) => !(updates.removeAssignees ?? []).includes(login)
              ),
              ...(updates.addAssignees ?? [])
            ])
          ]
        }))
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.updateItemFailed', 'Failed to update item')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [
      activeGitHubProjectHost,
      captureProjectBoardTaskSync,
      client,
      findProjectRowRepo,
      projectMutating
    ]
  )

  const mutateProjectRowField = useCallback(
    async (
      row: GitHubProjectRow,
      field: GitHubProjectField,
      value: GitHubProjectFieldMutationValue | null
    ): Promise<void> => {
      if (!client || !githubProjectTable || projectMutating) {
        return
      }
      setProjectMutating(true)
      try {
        const written =
          value === null
            ? githubProjectFieldClear.interpret(
                await githubProjectFieldClear.request(
                  client,
                  {
                    projectId: githubProjectTable.project.id,
                    host: activeGitHubProjectHost,
                    itemId: row.id,
                    fieldId: field.id
                  },
                  { timeoutMs: 30_000 }
                )
              )
            : githubProjectFieldUpdate.interpret(
                await githubProjectFieldUpdate.request(
                  client,
                  {
                    projectId: githubProjectTable.project.id,
                    host: activeGitHubProjectHost,
                    itemId: row.id,
                    fieldId: field.id,
                    value
                  },
                  { timeoutMs: 30_000 }
                )
              )
        const result = written
        if (result.ok === false) {
          throw new Error(
            result.error?.message ??
              translate(
                'tasks.projectBoard.updateProjectFieldFailed',
                'Failed to update project field'
              )
          )
        }
        const patchRow = (candidate: GitHubProjectRow): GitHubProjectRow => {
          const fieldValuesByFieldId = { ...candidate.fieldValuesByFieldId }
          if (value === null) {
            delete fieldValuesByFieldId[field.id]
          } else {
            fieldValuesByFieldId[field.id] = optimisticProjectFieldValue(field, value)
          }
          return { ...candidate, fieldValuesByFieldId }
        }
        setProjectRowItem((current) =>
          current && current.id === row.id ? patchRow(current) : current
        )
        setGithubProjectTable((table) =>
          table
            ? {
                ...table,
                rows: table.rows.map((candidate) =>
                  candidate.id === row.id ? patchRow(candidate) : candidate
                )
              }
            : table
        )
        if (value === null && isProjectRowOpen(row)) {
          setProjectFieldDrafts((current) => ({ ...current, [field.id]: '' }))
        }
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate(
                'tasks.projectBoard.updateProjectFieldFailed',
                'Failed to update project field'
              )
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, githubProjectTable, projectMutating]
  )

  const mutateProjectRowIssueType = useCallback(
    async (row: GitHubProjectRow, issueType: GitHubIssueType | null): Promise<void> => {
      if (!client || projectMutating) {
        return
      }
      const slug = splitRepositorySlug(row.content.repository)
      if (row.itemType !== 'ISSUE' || !slug || !row.content.number) {
        setProjectRowDetailError(
          translate(
            'tasks.projectBoard.issueTypeNotEditableOnMobile',
            'This project issue type cannot be edited from mobile.'
          )
        )
        return
      }
      setProjectMutating(true)
      try {
        const reply = await githubProjectIssueTypeUpdate.request(
          client,
          {
            owner: slug.owner,
            repo: slug.repo,
            host: activeGitHubProjectHost,
            number: row.content.number,
            issueTypeId: issueType?.id ?? null
          },
          { timeoutMs: 30_000 }
        )
        const result = githubProjectIssueTypeUpdate.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error?.message ??
              translate('tasks.projectBoard.updateIssueTypeFailed', 'Failed to update issue type')
          )
        }
        const patchRow = (candidate: GitHubProjectRow): GitHubProjectRow => ({
          ...candidate,
          content: { ...candidate.content, issueType }
        })
        setProjectRowItem((current) =>
          current && current.id === row.id ? patchRow(current) : current
        )
        setGithubProjectTable((table) =>
          table
            ? {
                ...table,
                rows: table.rows.map((candidate) =>
                  candidate.id === row.id ? patchRow(candidate) : candidate
                )
              }
            : table
        )
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.updateIssueTypeFailed', 'Failed to update issue type')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, projectMutating]
  )
  return {
    ...model,
    mutateProjectRowMetadata,
    mutateProjectRowField,
    mutateProjectRowIssueType
  }
}

export type ProjectMetadataActionsModel = ReturnType<typeof useMobileTasksProjectMetadataActions>
