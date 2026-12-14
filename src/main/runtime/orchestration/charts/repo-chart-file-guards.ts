import type { Stats } from 'node:fs'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { realFolderUnderRoot } from '../../../filesystem/real-folder-under-root'
import { OrchestrationError } from '../orchestration-error'

export const REPO_CHART_SEGMENTS = ['.orca', 'orchestration'] as const

export function errnoCode(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code
  }
  return undefined
}

export async function resolveRepoChartDir(projectRoot: string): Promise<{
  state: 'real' | 'missing' | 'other'
  realRoot: string
  dirPath: string
  realDirPath: string
}> {
  const realRoot = await realpath(projectRoot)
  const state = await realFolderUnderRoot(projectRoot, realRoot, REPO_CHART_SEGMENTS)
  return {
    state,
    realRoot,
    dirPath: join(projectRoot, ...REPO_CHART_SEGMENTS),
    realDirPath: join(realRoot, ...REPO_CHART_SEGMENTS)
  }
}

export async function ensureSafeRepoChartDir(projectRoot: string): Promise<{
  realRoot: string
  dirPath: string
  realDirPath: string
}> {
  const realRoot = await realpath(projectRoot)
  for (let depth = 1; depth <= REPO_CHART_SEGMENTS.length; depth += 1) {
    const prefix = REPO_CHART_SEGMENTS.slice(0, depth)
    const initialState = await realFolderUnderRoot(projectRoot, realRoot, prefix)
    if (initialState === 'other') {
      throw new OrchestrationError(
        'forbidden',
        'Refusing to write orchestration charts inside a symlinked or non-directory .orca path.'
      )
    }
    if (initialState === 'missing') {
      try {
        await mkdir(join(projectRoot, ...prefix))
      } catch (error) {
        if (errnoCode(error) !== 'EEXIST') {
          throw error
        }
      }
    }
    const verifiedState = await realFolderUnderRoot(projectRoot, realRoot, prefix)
    if (verifiedState !== 'real') {
      throw new OrchestrationError(
        'forbidden',
        'Refusing to write orchestration charts: .orca directory failed symlink verification.'
      )
    }
  }
  return {
    realRoot,
    dirPath: join(projectRoot, ...REPO_CHART_SEGMENTS),
    realDirPath: join(realRoot, ...REPO_CHART_SEGMENTS)
  }
}

export async function lstatRegularFileOrMissing(
  filePath: string,
  realDirPath: string,
  fileName: string,
  actionDescription: string
): Promise<{ stat: Stats; realFile: string } | null> {
  const stat = await lstat(filePath).catch((error: unknown) => {
    if (errnoCode(error) === 'ENOENT') {
      return null
    }
    throw error
  })
  if (!stat) {
    return null
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new OrchestrationError(
      'forbidden',
      `Refusing to ${actionDescription} symlinked or non-file orchestration chart "${fileName}".`
    )
  }
  const realFile = await realpath(filePath)
  if (realFile !== join(realDirPath, fileName)) {
    throw new OrchestrationError(
      'forbidden',
      `Refusing to ${actionDescription} orchestration chart "${fileName}" outside .orca/orchestration.`
    )
  }
  return { stat, realFile }
}
