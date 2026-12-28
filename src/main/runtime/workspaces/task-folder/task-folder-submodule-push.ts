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
  // Git scans outgoing history, which can reference a child already removed from the index.
  return configured === 'only' || configured === 'on-demand' ? configured : null
}
