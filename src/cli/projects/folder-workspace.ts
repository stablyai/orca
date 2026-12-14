import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { formatFolderWorkspaceCreateResult, withoutSetupFlagHint } from './project-format'
import { resolveProjectGroupId } from './project-group-selector'

export const FOLDER_WORKSPACE_HANDLERS: Record<string, CommandHandler> = {
  'folder-workspace create': async ({ flags, client, json }) => {
    const name = getOptionalStringFlag(flags, 'name')
    const projectGroupId = await resolveProjectGroupId(
      client,
      getRequiredStringFlag(flags, 'project-group')
    )
    const result = await client.call<FolderWorkspaceCreateResult>('folderWorkspace.create', {
      projectGroupId,
      ...(name ? { name } : {})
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
