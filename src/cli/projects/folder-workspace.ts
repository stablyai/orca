import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { formatFolderWorkspaceCreateResult, withoutSetupFlagHint } from './project-format'
import { resolveProjectGroupId } from './project-group-selector'
import {
  createFolderWorkspaceIdempotently,
  readFolderWorkspaceCreateRetryRequestFlag
} from './folder-workspace-create-idempotency'

export const FOLDER_WORKSPACE_HANDLERS: Record<string, CommandHandler> = {
  'folder-workspace create': async ({ flags, client, json, rawArgs }) => {
    const name = getOptionalStringFlag(flags, 'name')
    const retryRequestId = readFolderWorkspaceCreateRetryRequestFlag(flags)
    const projectGroupId = await resolveProjectGroupId(
      client,
      getRequiredStringFlag(flags, 'project-group'),
      retryRequestId !== undefined
    )
    const result = await createFolderWorkspaceIdempotently({
      client,
      params: { projectGroupId, ...(name ? { name } : {}) },
      resolvedProjectGroupId: projectGroupId,
      rawArgs,
      retryRequestId
    })
    // Both output formats drop advice for a --setup flag this command lacks.
    const { warning } = result.result
    printResult(
      warning
        ? { ...result, result: { ...result.result, warning: withoutSetupFlagHint(warning) } }
        : result,
      json,
      formatFolderWorkspaceCreateResult
    )
  }
}
