import { runTaskFolderGit } from './task-folder-git'

async function readRecursionSetting(
  cwd: string,
  key: string,
  asBoolean = false
): Promise<string | undefined> {
  try {
    return await runTaskFolderGit(cwd, ['config', ...(asBoolean ? ['--bool'] : []), '--get', key])
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return undefined
    }
    throw error
  }
}

export async function submodulePushMode(cwd: string): Promise<'only' | 'on-demand' | null> {
  const configured = await readRecursionSetting(cwd, 'push.recurseSubmodules')
  if (configured === 'only') {
    return 'only'
  }
  const onDemand =
    configured === undefined
      ? (await readRecursionSetting(cwd, 'submodule.recurse', true)) === 'true'
      : configured === 'on-demand'
  if (!onDemand) {
    return null
  }
  // Git can push an initialized child even if submodule.<name>.active is false.
  const status = await runTaskFolderGit(cwd, ['submodule', 'status', '--cached'])
  return status ? 'on-demand' : null
}
