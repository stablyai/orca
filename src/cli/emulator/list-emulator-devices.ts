import { isRepoOnCatalogHost } from '../../shared/execution-host/execution-host'
import { RuntimeClient } from '../runtime/client'
import type { Repo } from '../../shared/repository/repo-types'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { formatEmulatorDevices } from './emulator-device-format'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { getEmulatorCommandTarget } from './emulator-command-target'

export const listEmulatorDevices: CommandHandler = async ({ flags, client, cwd, json }) => {
  const workspace = getPresentNonBlankStringFlag(flags, 'from-workspace')
  if (workspace) {
    if (!client.isRemote) {
      throw new RuntimeClientError('invalid_argument', 'Choose a paired host with --environment.')
    }
    const local = new RuntimeClient(client.userDataPath, undefined, null, null)
    const {
      result: { repos }
    } = await local.call<{ repos: Repo[] }>('repo.list')
    const repo = repos.find(
      (r) => r.id === getRepoIdFromWorktreeId(workspace) && isRepoOnCatalogHost(r)
    )
    if (!repo) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the full ID of a registered local workspace.'
      )
    }
    const res = await client.call('emulator.projectDevices', {
      workspace,
      project: repo.gitRemoteIdentity?.canonicalKey
    })
    printResult(res, json, formatEmulatorDevices)
    return
  }
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const res = await client.call('emulator.listDevices', {
    worktree: target.worktree,
    includeShared: true
  })
  printResult(res, json, formatEmulatorDevices)
}
