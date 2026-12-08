import { randomBytes } from 'node:crypto'
import { readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import { isValidChartSlug } from '../../../../shared/orchestration/charts/chart-slug'
import {
  CHART_YAML_MAX_BYTES,
  parseChartFromYaml,
  serializeChartToYaml
} from '../../../../shared/orchestration/charts/chart-yaml-codec'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import { assertWindowsUsableNewPath } from '../../../filesystem/windows-entry-name'
import { OrchestrationError } from '../orchestration-error'
import {
  ensureSafeRepoChartDir,
  errnoCode,
  lstatRegularFileOrMissing,
  resolveRepoChartDir
} from './repo-chart-file-guards'

export type RepoChartWarning = {
  file: string
  message: string
}

export type RepoChartListResult = {
  charts: OrchestrationChartBlueprint[]
  warnings: RepoChartWarning[]
}

function projectChartId(projectId: string | undefined, slug: string): string {
  return projectId ? `proj_${projectId}_${slug}` : `proj_${slug}`
}

function normalizeProjectBlueprint(
  blueprint: OrchestrationChartBlueprint,
  slug: string,
  projectId: string | undefined
): OrchestrationChartBlueprint {
  const effectiveProjectId = projectId ?? blueprint.projectId
  return {
    ...blueprint,
    id: blueprint.id.trim() || projectChartId(effectiveProjectId, slug),
    slug,
    scope: 'project',
    ...(effectiveProjectId ? { projectId: effectiveProjectId } : {})
  }
}

async function readVerifiedRepoChartFile(
  dirPath: string,
  realDirPath: string,
  slug: string,
  projectId: string | undefined
): Promise<OrchestrationChartBlueprint | null> {
  const fileName = `${slug}.yaml`
  const verified = await lstatRegularFileOrMissing(
    join(dirPath, fileName),
    realDirPath,
    fileName,
    'read'
  )
  if (!verified) {
    return null
  }
  if (verified.stat.size > CHART_YAML_MAX_BYTES) {
    throw new OrchestrationError(
      'invalid_chart',
      `Chart "${fileName}" (${verified.stat.size} bytes) exceeds maximum size (${CHART_YAML_MAX_BYTES} bytes).`
    )
  }
  const raw = await readFile(verified.realFile, 'utf8')
  const parsed = parseChartFromYaml(raw, {
    fallbackMeta: {
      id: projectChartId(projectId, slug),
      slug,
      scope: 'project',
      ...(projectId ? { projectId } : {}),
      updatedAt: verified.stat.mtime.toISOString()
    }
  })
  if (!parsed.ok) {
    const first = parsed.errors[0]
    throw new OrchestrationError(
      'invalid_chart',
      first ? `${first.path}: ${first.message}` : `Failed to parse "${fileName}".`
    )
  }
  return normalizeProjectBlueprint(parsed.blueprint, slug, projectId)
}

export async function listRepoCharts(
  projectRoot: string,
  projectId?: string
): Promise<RepoChartListResult> {
  const resolved = await resolveRepoChartDir(projectRoot)
  if (resolved.state === 'missing') {
    return { charts: [], warnings: [] }
  }
  if (resolved.state === 'other') {
    throw new OrchestrationError(
      'forbidden',
      'Refusing to read .orca/orchestration through a symlinked or non-directory path.'
    )
  }
  const entries = (await readdir(resolved.realDirPath, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name)
  )
  const charts: OrchestrationChartBlueprint[] = []
  const warnings: RepoChartWarning[] = []
  for (const entry of entries) {
    if (!entry.name.endsWith('.yaml')) {
      continue
    }
    const slug = entry.name.slice(0, -'.yaml'.length)
    if (!isValidChartSlug(slug)) {
      warnings.push({ file: entry.name, message: `Invalid chart slug "${slug}" in filename.` })
      continue
    }
    if (entry.isSymbolicLink()) {
      warnings.push({ file: entry.name, message: 'Skipped symlinked chart YAML file.' })
      continue
    }
    try {
      const loaded = await readVerifiedRepoChartFile(
        resolved.dirPath,
        resolved.realDirPath,
        slug,
        projectId
      )
      if (loaded) {
        charts.push(loaded)
      }
    } catch (error) {
      warnings.push({
        file: entry.name,
        message: error instanceof Error ? error.message : 'Failed to load chart YAML file.'
      })
    }
  }
  return { charts, warnings }
}

export async function readRepoChart(
  projectRoot: string,
  slug: string,
  projectId?: string
): Promise<OrchestrationChartBlueprint | null> {
  if (!isValidChartSlug(slug)) {
    throw new OrchestrationError('invalid_chart', `Invalid chart slug "${slug}".`)
  }
  const resolved = await resolveRepoChartDir(projectRoot)
  if (resolved.state === 'missing') {
    return null
  }
  if (resolved.state === 'other') {
    throw new OrchestrationError(
      'forbidden',
      'Refusing to read .orca/orchestration through a symlinked or non-directory path.'
    )
  }
  return readVerifiedRepoChartFile(resolved.dirPath, resolved.realDirPath, slug, projectId)
}

export async function writeRepoChart(
  projectRoot: string,
  blueprint: OrchestrationChartBlueprint,
  projectId?: string
): Promise<OrchestrationChartBlueprint> {
  if (!isValidChartSlug(blueprint.slug)) {
    throw new OrchestrationError('invalid_chart', `Invalid chart slug "${blueprint.slug}".`)
  }
  const ensured = await ensureSafeRepoChartDir(projectRoot)
  const fileName = `${blueprint.slug}.yaml`
  const finalPath = join(ensured.dirPath, fileName)
  await lstatRegularFileOrMissing(finalPath, ensured.realDirPath, fileName, 'overwrite')
  await assertWindowsUsableNewPath(finalPath)

  const normalized = normalizeProjectBlueprint(
    {
      ...blueprint,
      updatedAt: blueprint.updatedAt || new Date().toISOString()
    },
    blueprint.slug,
    projectId
  )
  const yaml = serializeChartToYaml(normalized)
  const byteLength = Buffer.byteLength(yaml, 'utf8')
  if (byteLength > CHART_YAML_MAX_BYTES) {
    throw new OrchestrationError(
      'invalid_chart',
      `Serialized chart YAML (${byteLength} bytes) exceeds maximum size (${CHART_YAML_MAX_BYTES} bytes).`
    )
  }
  const tmpPath = durableWriteTempPath(
    finalPath,
    `${process.pid}-${randomBytes(4).toString('hex')}`
  )
  await writeFileDurable(tmpPath, finalPath, yaml)
  return normalized
}

export async function deleteRepoChart(projectRoot: string, slug: string): Promise<boolean> {
  if (!isValidChartSlug(slug)) {
    throw new OrchestrationError('invalid_chart', `Invalid chart slug "${slug}".`)
  }
  const resolved = await resolveRepoChartDir(projectRoot)
  if (resolved.state === 'missing') {
    return false
  }
  if (resolved.state === 'other') {
    throw new OrchestrationError(
      'forbidden',
      'Refusing to delete inside a symlinked or non-directory .orca/orchestration path.'
    )
  }
  const fileName = `${slug}.yaml`
  const finalPath = join(resolved.dirPath, fileName)
  const verified = await lstatRegularFileOrMissing(
    finalPath,
    resolved.realDirPath,
    fileName,
    'delete'
  )
  if (!verified) {
    return false
  }
  try {
    await unlink(finalPath)
    return true
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return false
    }
    throw error
  }
}
