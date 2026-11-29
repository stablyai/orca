import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export const createFolderWorkspace: CommandHandler = async ({ flags, client, json }) => {
  const group = getRequiredStringFlag(flags, 'group')
  const name = getRequiredStringFlag(flags, 'name')
  const folderPath = getOptionalStringFlag(flags, 'path')
  const {
    result: { groups }
  } = await client.call<{ groups: ProjectGroup[] }>('projectGroup.list')
  const byId = groups.filter((row) => row.id === group)
  const matches = byId.length ? byId : groups.filter((row) => row.name === group)
  if (matches.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Group "${group}" ${matches.length ? 'is ambiguous' : 'was not found'}. Choose a Group ID: ${
        (matches.length ? matches : groups).map((row) => `${row.name} (${row.id})`).join(', ') ||
        'no Groups on this Orca'
      }.`
    )
  }
  const response = await client.call<FolderWorkspaceCreateResult>('folderWorkspace.create', {
    projectGroupId: matches[0]!.id,
    name,
    ...(folderPath ? { folderPath } : {})
  })
  const { folderWorkspace } = response.result
  const selector = folderWorkspaceKey(folderWorkspace.id)
  printResult(
    { ...response, result: { ...response.result, selector } },
    json,
    ({ warning }) => `${folderWorkspace.name} (${selector})${warning ? `\n${warning}` : ''}`
  )
}
