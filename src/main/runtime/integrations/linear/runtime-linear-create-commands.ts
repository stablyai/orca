import { randomUUID } from 'node:crypto'
import { LINEAR_WRITE_BODY_CAP } from '../../../../shared/linear/agent-access'
import { createIssueForAgent as createLinearIssueForAgent } from '../../../linear/issues/linear-issue-mutations'
import { LinearWriteFailure } from '../../../linear/issues/linear-issue-write-support'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import type { LinearCurrentIssueContextHints } from '../../../../shared/linear/agent-access'
import type { LinearCreateResult } from '../../../../shared/linear/agent-result-types'
import { linearCreateTemplateApplied } from './linear-create-field-intent'
import { RuntimeLinearSaveFieldCommands } from './runtime-linear-save-fields-commands'

export class RuntimeLinearCreateCommands extends RuntimeLinearSaveFieldCommands {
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
    } = await this.runLinearAgentAction(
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
        const team = await this.resolveLinearCreateTeam(
          params.teamInput ?? params.teamKey,
          params.workspaceId,
          parent,
          signal
        )
        const createFields = {
          ...(await this.resolveLinearCreateFields(params, team, signal)),
          templateApplied: linearCreateTemplateApplied(params)
        }
        const parentId = parent?.issue.id ?? null
        const existing =
          params.writeId !== undefined
            ? await this.getMatchingLinearCreatedIssue(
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
          if (!this.linearCreatedIssueMatchesIntent(issue, createFields)) {
            throw new LinearWriteFailure(
              'unconfirmed',
              'Linear issue create could not be confirmed with the requested task fields.'
            )
          }
          return { issue, deduplicated: false }
        } catch (error) {
          if (error instanceof LinearWriteFailure && error.kind === 'duplicate_id') {
            const issue = await this.refetchLinearIssueAfterDuplicate(
              writeId,
              team.id,
              parentId,
              team.workspaceId,
              createFields,
              () =>
                this.linearCreateStyleUnconfirmed('create', writeId, null, {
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
        this.linearCreateStyleUnconfirmed('create', writeId, null, {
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
    return this.linearCreateResult(result.issue, team.workspaceId, writeId, result.deduplicated)
  }
}
