import { opendir, realpath, stat } from 'node:fs/promises'
import { relative, isAbsolute, basename } from 'node:path'
import {
  getRepoDialableSshTargetId,
  isRepoOnCatalogHost
} from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import type { Repo } from '#shared/repository/repo-types'
import { MAX_ORCA_YAML_COLLECTION_ENTRIES } from '#shared/workspace-setup/orca-yaml-file-limit'
import { readContainedPipeline } from './read-contained-pipeline'
import { validatePipeline } from '#shared/pipelines/validate-pipeline'
import type { PipelineValidation, SavedPipeline } from '#shared/pipelines/pipeline-schema'
import type { PipelineCatalog, PipelineEntry } from '#shared/pipelines/pipeline-catalog'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { blockedWslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'
import { joinWorktreeRelativePath } from '../filesystem/runtime-relative-paths'

function fileError(error: unknown): PipelineValidation {
  return {
    valid: false,
    diagnostics: [{ path: '$', message: errorMessage(error) }]
  }
}

async function resolveDirectory(directory: string) {
  const path = await realpath(directory)
  const { dev, ino } = await stat(path, { bigint: true })
  return { path, dev, ino }
}

export async function readPipelineCatalog(
  repo: Repo | undefined,
  personal: readonly SavedPipeline[]
): Promise<PipelineCatalog> {
  const pipelines: PipelineEntry[] = []
  const warnings: string[] = []
  const repositoryIds = new Set<string>()
  if (personal.length > MAX_ORCA_YAML_COLLECTION_ENTRIES) {
    throw new Error('At most 256 personal pipelines are supported')
  }
  if (repo) {
    if (getRepoDialableSshTargetId(repo)) {
      throw new Error(
        'Pipelines are not supported for legacy ssh: repositories; use the repository host runtime.'
      )
    }
    if (!isRepoOnCatalogHost(repo)) {
      throw new Error('Read pipelines on the repository host runtime (use --environment).')
    }
    const blocked = await blockedWslDistroForPath(repo.path)
    if (blocked) {
      throw new Error(`Cannot read pipelines while WSL distro ${blocked.distro} is unavailable.`)
    }
    const root = windowsFsPath(repo.path)
    const directory = windowsFsPath(joinWorktreeRelativePath(repo.path, '.orca/pipelines'))
    let iterator: Awaited<ReturnType<typeof opendir>> | undefined
    let checkoutBoundary: string | undefined
    let pipelineBoundary: string | undefined
    let checked: Awaited<ReturnType<typeof resolveDirectory>> | undefined
    try {
      const rootPath = await realpath(root)
      checked = await resolveDirectory(directory)
      const directoryPath = checked.path
      checkoutBoundary = rootPath
      pipelineBoundary = directoryPath
      const delta = relative(rootPath, directoryPath)
      if (
        isAbsolute(delta) ||
        delta === '..' ||
        delta.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
      ) {
        throw new Error('Pipeline directory must stay inside the primary checkout')
      }
      iterator = await opendir(directory)
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    if (iterator) {
      const files: string[] = []
      for await (const entry of iterator) {
        if (!entry.name.endsWith('.yaml')) {
          continue
        }
        if (files.length >= MAX_ORCA_YAML_COLLECTION_ENTRIES) {
          throw new Error('At most 256 pipeline files are supported per repository')
        }
        files.push(entry.name)
      }
      // A directory swapped before opendir would list names from outside the checkout.
      const listed = await resolveDirectory(directory)
      if (
        listed.path !== checked?.path ||
        listed.dev !== checked.dev ||
        listed.ino !== checked.ino
      ) {
        throw new Error('Pipeline directory changed during discovery')
      }
      for (const name of files.sort()) {
        const id = basename(name, '.yaml')
        repositoryIds.add(id)
        const location = joinWorktreeRelativePath(directory, name)
        let validation: PipelineValidation
        try {
          validation = validatePipeline(
            await readContainedPipeline(location, checkoutBoundary!, pipelineBoundary!, name)
          )
          if (validation.valid && validation.pipeline.id !== basename(name, '.yaml')) {
            validation = {
              valid: false,
              diagnostics: [{ path: 'id', message: 'Pipeline id must match its filename' }]
            }
          }
        } catch (error) {
          validation = fileError(error)
        }
        pipelines.push({ id, source: 'repository', location, validation })
      }
    }
  }
  const personalIds = new Set<string>()
  for (const [index, saved] of personal.entries()) {
    const validation =
      typeof saved?.content === 'string'
        ? validatePipeline(saved.content)
        : fileError(new Error('Saved pipeline content must be YAML text'))
    if (validation.valid && repositoryIds.has(validation.pipeline.id)) {
      warnings.push(
        `Pipeline ${validation.pipeline.id}: repository definition takes precedence over personal definition.`
      )
      continue
    }
    if (validation.valid && personalIds.has(validation.pipeline.id)) {
      warnings.push(
        `Pipeline ${validation.pipeline.id}: first personal definition takes precedence.`
      )
      continue
    }
    if (validation.valid) {
      personalIds.add(validation.pipeline.id)
    }
    pipelines.push({
      id: validation.valid ? validation.pipeline.id : null,
      source: 'personal',
      location: `profile.pipelines[${index}]`,
      validation
    })
  }
  return { pipelines, warnings }
}
