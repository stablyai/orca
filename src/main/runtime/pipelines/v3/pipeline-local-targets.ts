import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { BigIntStats } from 'node:fs'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { TargetPin } from '../../../../shared/pipelines/v3/pipeline-v3-target'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  gitOptionalLocksDisabledEnv,
  offlineGitEnv
} from '../../../git/command-runner/git-environment/git-process-env'

export type PipelineResourceWorkspace = {
  id: string
  instanceId: string
  path: string
  projectId: string
  hostId: string
  kind: 'git' | 'folder'
}

type LocalTarget = Extract<TargetPin, { namespace: 'workspace' | 'git.index' }>

function identity(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function inode(stat: BigIntStats): string {
  return identity(String(stat.dev), String(stat.ino), String(stat.birthtimeNs))
}

async function gitIndex(
  root: string,
  rootStat: BigIntStats,
  workspace: PipelineResourceWorkspace
): Promise<LocalTarget | undefined> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))
  )
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--show-toplevel', '--git-path', 'index'],
    {
      cwd: root,
      env: gitOptionalLocksDisabledEnv(offlineGitEnv(env))
    }
  )
  const [top, rawIndex, ...extra] = stdout.replace(/\r?\n$/, '').split(/\r?\n/)
  if (!top || !rawIndex || extra.length || !isAbsolute(top) || (await realpath(top)) !== root) {
    return undefined
  }
  const indexPath = resolve(root, rawIndex)
  if (basename(indexPath) !== 'index' || parseWslUncPath(indexPath)) {
    return undefined
  }
  const gitDir = await realpath(dirname(indexPath))
  const index = join(gitDir, 'index')
  const indexKey = identity(process.platform === 'win32' ? index.toLowerCase() : index)
  const stat = await lstat(index, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (stat && (!stat.isFile() || stat.nlink !== 1n)) {
    return undefined
  }
  return {
    hostId: workspace.hostId,
    namespace: 'git.index',
    slot: { indexKey },
    expected: stat
      ? {
          kind: 'existing',
          instanceId: identity(inode(rootStat), inode(stat)),
          incarnation: identity(String(stat.ctimeNs), String(stat.size))
        }
      : { kind: 'absent' }
  }
}

export async function observeLocalPipelineTarget(
  workspace: PipelineResourceWorkspace,
  namespace: LocalTarget['namespace']
): Promise<LocalTarget | undefined> {
  if (
    workspace.hostId !== 'local' ||
    parseWslUncPath(workspace.path) ||
    !isAbsolute(workspace.path)
  ) {
    return undefined
  }
  try {
    const root = await realpath(workspace.path)
    const stat = await lstat(root, { bigint: true })
    if (!stat.isDirectory() || parseWslUncPath(root)) {
      return undefined
    }
    if (namespace === 'git.index') {
      return workspace.kind === 'git' ? await gitIndex(root, stat, workspace) : undefined
    }
    return {
      hostId: workspace.hostId,
      namespace: 'workspace',
      slot: { workspaceId: workspace.id },
      expected: { kind: 'existing', instanceId: workspace.instanceId, incarnation: inode(stat) }
    }
  } catch {
    return undefined
  }
}
