import { posix as pathPosix } from 'node:path'
import { summarizeSkillMarkdown } from '../../../shared/skills/discovery/skill-metadata'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoverySource,
  SkillSourceKind
} from '../../../shared/skills/discovery/skills'
import {
  sortDiscoveredSkills,
  sortSkillDiscoverySources,
  sourceKindForSkill,
  sourceLabelForSkill,
  stablePathId
} from './skill-discovery-classification'
import { claudeSyncedCopyKey, mergeClaudeSyncedCopies } from './claude-synced-skill-copies'
import { MAX_MARKDOWN_BYTES } from './skill-discovery-summary'
import { wslFolderDigests } from '../filesystem/skill-folder-digest'
import { loadableSkillFolders, skillFoldersCopy } from './skill-loadable-folders'
import type { SkillScanRoot } from './skill-discovery-sources'
import { rootMayContainSourceKind } from './skill-discovery-source-filter'
import { bundledSkillDiscoveryName } from './bundled-skill-discovery-name'
import {
  bundledSkillNames,
  requestedBundledSkillName
} from '../../../shared/skills/bundled/bundled-skill-names'

export type WslSkillDiscoveryObservation = {
  rows: { canonicalSkillFilePath: string; skill: DiscoveredSkill; syncedCopyKey?: string }[]
  sources: SkillDiscoverySource[]
  scannedAt: number
}

function readProtocolField(fields: string[], index: number): string {
  const value = fields[index]
  if (value === undefined) {
    throw new Error('WSL skill discovery returned an incomplete response.')
  }
  return value
}

export function readWslSkillDiscoveryObservation(
  output: string,
  roots: readonly SkillScanRoot[],
  scannedAt = Date.now()
): WslSkillDiscoveryObservation {
  const fields = output.split('\0')
  const rootExists = new Map<number, boolean>()
  const rows: WslSkillDiscoveryObservation['rows'] = []
  // The script sends a linked file's text once; its other rows arrive empty and reuse it.
  const summaries = new Map<
    string,
    {
      summary: ReturnType<typeof summarizeSkillMarkdown>
      bundledName?: string
      markdown: string | null
    }
  >()
  let syncedFiles = ''
  let syncedHashes = ''
  let index = 0
  while (index < fields.length && fields[index]) {
    const recordKind = fields[index++]
    if (recordKind === 'H') {
      syncedFiles = readProtocolField(fields, index++)
      syncedHashes = readProtocolField(fields, index++)
      continue
    }
    const rootIndex = Number.parseInt(readProtocolField(fields, index++), 10)
    const root = roots[rootIndex]
    if (!root) {
      throw new Error('WSL skill discovery returned an unknown source.')
    }
    if (recordKind === 'R') {
      rootExists.set(rootIndex, readProtocolField(fields, index++) === '1')
      continue
    }
    if (recordKind !== 'S') {
      throw new Error('WSL skill discovery returned an invalid response.')
    }

    const skillFilePath = readProtocolField(fields, index++)
    const canonicalSkillFilePath = readProtocolField(fields, index++)
    const updatedAtSeconds = Number.parseInt(readProtocolField(fields, index++), 10)
    const encodedMarkdown = readProtocolField(fields, index++)
    let read = encodedMarkdown ? undefined : summaries.get(canonicalSkillFilePath)
    if (!read) {
      const bytes = Buffer.from(encodedMarkdown, 'base64')
      const markdown = bytes.toString('utf8')
      const summary = summarizeSkillMarkdown(markdown)
      read = {
        summary,
        bundledName: bundledSkillDiscoveryName(summary.name, markdown),
        markdown: bytes.length < MAX_MARKDOWN_BYTES ? markdown : null
      }
      summaries.set(canonicalSkillFilePath, read)
    }
    const { summary, bundledName, markdown } = read
    const directoryPath = pathPosix.dirname(skillFilePath)
    const sourceKind = sourceKindForSkill(root, skillFilePath, pathPosix)
    const directoryName = pathPosix.basename(directoryPath)
    const skill: DiscoveredSkill = {
      id: stablePathId(canonicalSkillFilePath),
      name: summary.name ?? directoryName,
      ...(summary.name && !summary.nameFromHeading ? {} : { unnamed: true as const }),
      ...(bundledName ? { bundledName } : {}),
      description: summary.description,
      // Copy shared root tags so later merges cannot mutate sibling skills/sources.
      providers: [...root.providers],
      sourceKind,
      sourceLabel: sourceLabelForSkill(root, sourceKind),
      ...(root.pluginName ? { pluginName: root.pluginName } : {}),
      rootPath: root.path,
      rootPaths: [root.path],
      directoryPath,
      skillFilePath,
      installed: true,
      updatedAt: Number.isFinite(updatedAtSeconds) ? updatedAtSeconds * 1000 : null
    }
    rows.push({
      canonicalSkillFilePath,
      skill,
      syncedCopyKey: claudeSyncedCopyKey(skill, markdown)
    })
  }

  for (const root of roots) {
    const skills = rows.map((row) => row.skill).filter((skill) => skill.rootPath === root.path)
    const loadable = loadableSkillFolders(
      root.path,
      skills.map((skill) => skill.directoryPath),
      pathPosix
    )
    for (const skill of skills.filter(({ directoryPath }) => loadable.has(directoryPath))) {
      skill.skillFolders = [{ rootPath: root.path, name: pathPosix.basename(skill.directoryPath) }]
    }
  }

  const digests = wslFolderDigests(
    rows.filter((row) => row.syncedCopyKey).map((row) => row.skill.directoryPath),
    syncedFiles,
    syncedHashes
  )
  for (const row of rows) {
    const digest = digests.get(row.skill.directoryPath)
    row.syncedCopyKey = row.syncedCopyKey && digest && `${row.syncedCopyKey}\0${digest}`
  }

  const sources: SkillDiscoverySource[] = roots.map((root, rootIndex) => {
    const exists = rootExists.get(rootIndex) ?? false
    return {
      ...root,
      providers: [...root.providers],
      exists,
      skippedReason: exists ? undefined : 'missing'
    }
  })
  return {
    rows,
    sources: sortSkillDiscoverySources(sources),
    scannedAt
  }
}

export function projectWslSkillDiscovery(
  observation: WslSkillDiscoveryObservation,
  sourceKinds?: readonly SkillSourceKind[],
  names?: readonly string[]
): SkillDiscoveryResult {
  const normalizedNames = names
    ?.flatMap((name) => bundledSkillNames(name.trim().toLowerCase()))
    .filter(Boolean)
  const expectedNames = normalizedNames?.length ? new Set(normalizedNames) : undefined
  const skillsByCanonicalPath = new Map<string, DiscoveredSkill>()
  const copyKeyByPath = new Map<string, string>()
  for (const { canonicalSkillFilePath, skill, syncedCopyKey } of observation.rows) {
    if (sourceKinds?.length && !sourceKinds.includes(skill.sourceKind)) {
      continue
    }
    const directoryName = pathPosix.basename(skill.directoryPath)
    if (
      expectedNames &&
      !expectedNames.has(skill.name.trim().toLowerCase()) &&
      !expectedNames.has(directoryName.trim().toLowerCase())
    ) {
      continue
    }
    // Filter aliases before deduplication; each name/source may select a different row.
    const existing = skillsByCanonicalPath.get(canonicalSkillFilePath)
    if (existing) {
      if (
        pathPosix.basename(skill.directoryPath) === skill.name &&
        bundledSkillNames(existing.name)
          .slice(1)
          .includes(pathPosix.basename(existing.directoryPath))
      ) {
        existing.directoryPath = skill.directoryPath
        existing.skillFilePath = skill.skillFilePath
      }
      existing.skillFolders?.push(...(skill.skillFolders ?? []))
      const existingRoots = (existing.rootPaths ??= [existing.rootPath])
      for (const rootPath of skill.rootPaths ?? [skill.rootPath]) {
        if (!existingRoots.includes(rootPath)) {
          existingRoots.push(rootPath)
        }
      }
      for (const provider of skill.providers) {
        if (!existing.providers.includes(provider)) {
          existing.providers.push(provider)
        }
      }
      continue
    }
    if (syncedCopyKey) {
      copyKeyByPath.set(canonicalSkillFilePath, syncedCopyKey)
    }
    skillsByCanonicalPath.set(canonicalSkillFilePath, {
      ...skill,
      providers: [...skill.providers],
      rootPaths: [...(skill.rootPaths ?? [skill.rootPath])],
      skillFolders: [...(skill.skillFolders ?? [])]
    })
  }
  return {
    skills: sortDiscoveredSkills(
      mergeClaudeSyncedCopies(skillsByCanonicalPath, copyKeyByPath).map(
        ({ skillFolders, ...skill }) => ({
          ...skill,
          ...skillFoldersCopy(skill.name, skillFolders),
          name: requestedBundledSkillName(skill.name, names)
        })
      )
    ),
    sources: observation.sources
      .filter((source) => rootMayContainSourceKind(source, sourceKinds))
      .map((source) => ({ ...source, providers: [...source.providers] })),
    scannedAt: observation.scannedAt
  }
}

export function parseWslSkillDiscoveryOutput(
  output: string,
  roots: readonly SkillScanRoot[],
  scannedAt = Date.now(),
  sourceKinds?: readonly SkillSourceKind[],
  names?: readonly string[]
): SkillDiscoveryResult {
  return projectWslSkillDiscovery(
    readWslSkillDiscoveryObservation(output, roots, scannedAt),
    sourceKinds,
    names
  )
}
