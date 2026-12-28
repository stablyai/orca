import { joinWorktreePath } from './import-candidate-paths'
import {
  dirnameRel,
  mapBudgetedBatches,
  resolveRelativeConfigPath,
  runWithReadSlot,
  type LoadBudget
} from './tsconfig-config-dir'
import {
  MAX_TSCONFIG_BYTES,
  mergeExtendedTsconfig,
  parseTsconfigPathsJson
} from './tsconfig-paths-resolver'
import { mergeTsconfigOwnershipScope, type TsconfigProject } from './tsconfig-project-ownership'

export type TsconfigReadFile = (
  filePath: string
) => Promise<{ content: string; isBinary?: boolean } | null>

export type GraphCtx = {
  worktreePath: string
  readFile: TsconfigReadFile
  budget: LoadBudget
}

export type ProjectNode = {
  project: TsconfigProject
  hasExplicitPaths: boolean
  referencePaths: string[]
  truncated: boolean
  discoveryTruncated: boolean
}

export const MAX_READ_CONCURRENCY = 4
const MAX_EXTENDS_DEPTH = 4

export async function resolveProjectWithExtends(
  ctx: GraphCtx,
  configPath: string,
  templateConfigDir: string,
  depth: number,
  visited: Set<string>,
  rawText?: string
): Promise<ProjectNode | null> {
  if (depth > MAX_EXTENDS_DEPTH || visited.has(configPath)) {
    return null
  }
  if (ctx.budget.signal?.aborted) {
    ctx.budget.hadReadError = true
    return null
  }
  visited.add(configPath)
  const fileData =
    rawText !== undefined
      ? { content: rawText }
      : await runWithReadSlot(ctx.budget, MAX_READ_CONCURRENCY, () =>
          ctx.readFile(joinWorktreePath(ctx.worktreePath, configPath))
        ).then((res) => (res.ok ? res.value : null))
  if (!fileData || fileData.isBinary || fileData.content.length > MAX_TSCONFIG_BYTES) {
    return null
  }
  const configDir = dirnameRel(configPath)
  const parsed = parseTsconfigPathsJson(
    fileData.content,
    configDir,
    templateConfigDir,
    configPath === 'jsconfig.json' || configPath.endsWith('/jsconfig.json')
  )
  if (parsed.invalid) {
    return null
  }
  const resolvedRefs = [
    ...new Set(
      parsed.referencePaths
        .map((p) => resolveRelativeConfigPath(configDir, p, '/tsconfig.json'))
        .filter((p): p is string => p !== null)
    )
  ]
  // TypeScript 5.0+ array `extends` gives later entries precedence over earlier ones.
  let truncated = Boolean(parsed.truncated)
  let discoveryTruncated = Boolean(parsed.discoveryTruncated)
  let inheritanceIncomplete = Boolean(parsed.extendsTruncated)
  const unvisitedExt: string[] = []
  for (const ext of parsed.extendsPaths.toReversed()) {
    const resolved = resolveRelativeConfigPath(configDir, ext, '.json')
    if (resolved === null) {
      truncated = discoveryTruncated = inheritanceIncomplete = true
    } else if (!visited.has(resolved)) {
      unvisitedExt.push(resolved)
    }
  }
  let { config, scope } = parsed
  if (unvisitedExt.length > 0 && depth >= MAX_EXTENDS_DEPTH) {
    truncated = discoveryTruncated = inheritanceIncomplete = true
  } else if (unvisitedExt.length > 0) {
    const parents = await mapBudgetedBatches(
      unvisitedExt,
      MAX_READ_CONCURRENCY,
      ctx.budget,
      (ext) => resolveProjectWithExtends(ctx, ext, templateConfigDir, depth + 1, new Set(visited))
    )
    if (parents.length < unvisitedExt.length) {
      inheritanceIncomplete = discoveryTruncated = true
    }
    for (const parent of parents) {
      if (!parent) {
        ctx.budget.hadReadError = true
        inheritanceIncomplete = discoveryTruncated = true
        continue
      }
      truncated ||= parent.truncated
      discoveryTruncated ||= parent.discoveryTruncated
      config = mergeExtendedTsconfig(config, {
        ...parent.project,
        hasExplicitPaths: parent.hasExplicitPaths
      })
      scope = mergeTsconfigOwnershipScope(scope, parent.project.scope)
    }
  }
  if (inheritanceIncomplete) {
    scope = { ...scope, incompleteInheritance: true }
  }
  const project: TsconfigProject = {
    configPath,
    configDir,
    baseUrl: config.baseUrl,
    hasExplicitBaseUrl: Boolean(config.hasExplicitBaseUrl),
    rules: config.rules,
    scope
  }
  return {
    project,
    hasExplicitPaths: Boolean(config.hasExplicitPaths),
    referencePaths: resolvedRefs,
    truncated,
    discoveryTruncated
  }
}
