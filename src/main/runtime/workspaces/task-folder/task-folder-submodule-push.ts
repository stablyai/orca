import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readGitlinkPaths } from '../../../git/worktrees/removal/worktree-submodule-repositories'
import { runTaskFolderGit } from './task-folder-git'

async function readRecursionSetting(cwd: string): Promise<string | undefined> {
  // Git applies these keys to the same setting in config order, including across scopes.
  const settings = await runTaskFolderGit(cwd, [
    'config',
    '--null',
    '--get-regexp',
    '^(push\\.recursesubmodules|submodule\\.recurse)$'
  ]).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return ''
    }
    throw error
  })
  const last = settings.split('\0').at(-2)
  if (last === 'submodule.recurse' || last?.startsWith('submodule.recurse\n')) {
    const enabled = await runTaskFolderGit(cwd, ['config', '--bool', '--get', 'submodule.recurse'])
    return enabled === 'true' ? 'on-demand' : 'no'
  }
  return last?.slice('push.recursesubmodules\n'.length)
}

export async function submodulePushMode(cwd: string): Promise<'only' | 'on-demand' | null> {
  const configured = await readRecursionSetting(cwd)
  if (configured === 'only') {
    return 'only'
  }
  if (configured !== 'on-demand') {
    return null
  }
  // Git can push inactive children and skips unpopulated gitlinks without a .gitmodules entry.
  const links = await readGitlinkPaths({ cwd, wslDistro: parseWslUncPath(cwd)?.distro })
  return links.length ? 'on-demand' : null
}
