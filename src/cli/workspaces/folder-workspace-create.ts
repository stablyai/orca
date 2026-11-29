import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'

export const createFolderWorkspace: CommandHandler = async ({ flags, client, cwd, json }) => {
  const group = getRequiredStringFlag(flags, 'group')
  const name = getRequiredStringFlag(flags, 'name')
  const path = getOptionalStringFlag(flags, 'path')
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
  const target = matches[0]!
  const remote =
    (client.isRemote && client.environmentSelector !== 'local') ||
    getRepoExecutionHostId(target) !== LOCAL_EXECUTION_HOST_ID
  const folderPath = path && resolveRepoPathArgument(path, cwd, remote, 'Remote Folder Workspace')
  const response = await client.call<FolderWorkspaceCreateResult>('folderWorkspace.create', {
    projectGroupId: target.id,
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
