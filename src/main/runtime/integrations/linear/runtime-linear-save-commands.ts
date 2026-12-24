import { randomUUID } from 'node:crypto'
import { LINEAR_WRITE_BODY_CAP } from '../../../../shared/linear/agent-access'
import { LinearWriteFailure } from '../../../linear/issues/linear-issue-write-support'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import { runLinearWriteAction } from './runtime-linear-write-action'
import {
  createIssueForAgent as createLinearIssueForAgent,
  updateIssueForAgent as updateLinearIssueForAgent
} from '../../../linear/issues/linear-issue-mutations'
import type {
  LinearCurrentIssueContextHints,
  LinearSaveIssueRequest
} from '../../../../shared/linear/agent-access'
import type {
  LinearCreateResult,
  LinearSaveIssueResult
} from '../../../../shared/linear/agent-result-types'
import { linearCreateTemplateApplied } from './linear-create-field-intent'
import { linearCreateStyleUnconfirmed } from './linear-write-retry'
import { linearCreateResult } from './linear-write-results'
import {
  getMatchingLinearCreatedIssue,
  refetchLinearIssueAfterDuplicate,
  linearCreatedIssueMatchesIntent
} from './linear-write-dedupe'
import { resolveLinearCreateTeam } from './linear-team-resolution'
import { resolveLinearCreateFields } from './linear-create-fields'
import { buildLinearSaveUpdate } from './linear-save-update'
import { linearIssueMatchesIntent } from './linear-saved-issue-comparison'
import { RuntimeLinearCommandBase } from './runtime-linear-command-base'

export class RuntimeLinearSaveCommands extends RuntimeLinearCommandBase {
  async linearIssueCreate(
    params: {
      title: string
      body?: string
      teamInput?: string
      teamKey?: string
      state?: string
      assignee?: string | null
      priority?: number
      estimate?: number | null
      dueDate?: string | null
      labels?: string[]
      projectInput?: string | null
      parentInput?: string
      parentCurrent?: boolean
      templateId?: string
      useDefaultTemplate?: boolean
      workspaceId?: string
      writeId?: string
      context?: LinearCurrentIssueContextHints
    },
    cancellation?: AbortSignal
  ): Promise<LinearCreateResult> {
    // Whitespace-only is omitted (as on desktop); '' alone is an explicit clear. Covers save-issue, which bypasses the create schema.
    const body =
      params.body !== undefined && params.body !== '' && params.body.trim() === ''
        ? undefined
        : params.body
    if ((body?.length ?? 0) > LINEAR_WRITE_BODY_CAP) {
      throw linearError('linear_body_too_large', 'Linear issue body is too large.')
    }
    const writeId = params.writeId ?? randomUUID()
    const {
      owner: { team, parent },
      result
    } = await runLinearWriteAction(
      async (signal) => {
        const parent =
          params.parentInput || params.parentCurrent
            ? await this.resolveLinearAgentWriteTarget(
                {
                  input: params.parentInput,
                  current: params.parentCurrent,
                  workspaceId: params.workspaceId,
                  context: params.context
                },
                signal
              )
            : null
        if (parent && params.workspaceId && params.workspaceId !== parent.workspaceId) {
          throw linearError(
            'linear_invalid_workspace',
            'The parent issue belongs to a different workspace.'
          )
        }
        const team = await resolveLinearCreateTeam(
          params.teamInput ?? params.teamKey,
          params.workspaceId,
          parent,
          signal
        )
        const createFields = {
          ...(await resolveLinearCreateFields(params, team, signal)),
          templateApplied: linearCreateTemplateApplied(params)
        }
        const parentId = parent?.issue.id ?? null
        const existing =
          params.writeId !== undefined
            ? await getMatchingLinearCreatedIssue(
                writeId,
                team.id,
                parentId,
                team.workspaceId,
                true,
                createFields,
                signal
              )
            : null
        return { team, parent, parentId, createFields, existing }
      },
      async ({ team, parent, parentId, createFields, existing }, options) => {
        if (existing) {
          return { issue: existing, deduplicated: true }
        }

        try {
          const issue = await createLinearIssueForAgent(
            team.id,
            params.title,
            body,
            team.workspaceId,
            {
              id: writeId,
              parentId,
              templateId: params.templateId,
              useDefaultTemplate: params.useDefaultTemplate,
              ...createFields,
              ...options
            }
          )
          if (!linearCreatedIssueMatchesIntent(issue, createFields)) {
            throw new LinearWriteFailure(
              'unconfirmed',
              'Linear issue create could not be confirmed with the requested task fields.'
            )
          }
          return { issue, deduplicated: false }
        } catch (error) {
          if (error instanceof LinearWriteFailure && error.kind === 'duplicate_id') {
            const issue = await refetchLinearIssueAfterDuplicate(
              writeId,
              team.id,
              parentId,
              team.workspaceId,
              createFields,
              () =>
                linearCreateStyleUnconfirmed('create', writeId, null, {
                  team,
                  parent,
                  title: params.title,
                  bodyRequired: body !== undefined,
                  bodyEmpty: body === '',
                  createFields,
                  templateId: params.templateId,
                  useDefaultTemplate: params.useDefaultTemplate
                }),
              options.signal
            )
            return { issue, deduplicated: true }
          }
          throw error
        }
      },
      ({ team, parent, createFields }, cause) =>
        linearCreateStyleUnconfirmed('create', writeId, null, {
          team,
          parent,
          title: params.title,
          bodyRequired: body !== undefined,
          bodyEmpty: body === '',
          createFields,
          templateId: params.templateId,
          useDefaultTemplate: params.useDefaultTemplate,
          cause
        }),
      cancellation
    )
    if (parent) {
      this.notifyLinearLinkedIssueUpdated(parent.workspaceId, parent.issue.identifier)
    }
    return linearCreateResult(result.issue, team.workspaceId, writeId, result.deduplicated)
  }

  async linearSaveIssue(
    params: LinearSaveIssueRequest,
    cancellation?: AbortSignal
  ): Promise<LinearSaveIssueResult> {
    if ((params.description?.length ?? 0) > LINEAR_WRITE_BODY_CAP) {
      throw linearError('linear_body_too_large', 'Linear issue body is too large.')
    }
    if (!params.input && !params.current) {
      if (!params.title || !params.team) {
        throw linearError(
          'linear_write_failed',
          'Creating with save-issue requires both team and title.'
        )
      }
      const created = await this.linearIssueCreate(
        {
          title: params.title,
          body: params.description,
          teamInput: params.team,
          state: params.state,
          assignee: params.assignee,
          priority: params.priority,
          estimate: params.estimate,
          dueDate: params.dueDate,
          labels: params.labels,
          // Supplied labels replace the complete set; a default template would merge extra labels.
          useDefaultTemplate: params.labels !== undefined ? false : undefined,
          projectInput: params.project,
          parentInput: params.parentId ?? undefined,
          workspaceId: params.workspaceId,
          writeId: params.writeId,
          context: params.context
        },
        cancellation
      )
      return { ...created, meta: { ...created.meta, created: true } }
    }
    if (params.team !== undefined) {
      throw linearError('linear_write_failed', 'Team can only be set when creating an issue.')
    }
    const {
      owner: { target },
      result: updated
    } = await runLinearWriteAction(
      async (signal) => {
        const target = await this.resolveLinearAgentWriteTarget(params, signal)
        const current = await this.readLinearAgentIssueWriteRecord(
          target.issue.id,
          target.workspaceId,
          signal
        )
        const fields = await buildLinearSaveUpdate(
          params,
          current,
          target.workspaceId,
          (parent, parentSignal) => this.resolveLinearAgentWriteTarget(parent, parentSignal),
          signal
        )
        if (Object.keys(fields).length === 0) {
          throw linearError('linear_write_failed', 'No issue fields were provided to save.')
        }
        const alreadySet = await linearIssueMatchesIntent(current, fields, 'source')
        return { target, current, fields, alreadySet }
      },
      async ({ target, current, fields, alreadySet }, options) => {
        if (alreadySet) {
          return current
        }
        const saved = await updateLinearIssueForAgent(
          target.issue.id,
          fields,
          target.workspaceId,
          options
        )
        if (!(await linearIssueMatchesIntent(saved, fields, 'markdown'))) {
          throw new LinearWriteFailure('unconfirmed', 'Linear issue save could not be confirmed.')
        }
        return saved
      },
      ({ target }, cause) =>
        linearError(
          'linear_write_unconfirmed',
          'Linear may have applied the issue save, but Orca could not confirm it.',
          {
            nextSteps: [
              `Run \`orca linear issue ${target.issue.identifier} --workspace ${target.workspaceId} --json\` before retrying.`
            ],
            ...(cause ? { cause } : {})
          }
        ),
      cancellation
    )
    void this.notifyLinearLinkedIssueUpdated(target.workspaceId, target.issue.identifier)
    return {
      issue: updated,
      meta: {
        workspaceId: target.workspaceId,
        created: false
      }
    }
  }
}
