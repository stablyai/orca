import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AiMemoryExportRequest,
  AiMemoryExportResult,
  AiMemoryImportRequest,
  AiMemoryImportResult,
  AiMemoryMaintenanceAction,
  AiMemoryMaintenanceResult,
  AiMemoryProviderConfig
} from '../../../shared/ai-memory/ai-memory-types'
import { runAkitaCli } from './akita-ai-memory-cli'
import {
  inferTitleFromPath,
  listAkitaPages,
  readAkitaPage,
  writeAkitaPage
} from './akita-ai-memory-pages'

async function collectMarkdownFiles(dir: string, rootDir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const results: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue
    }
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await collectMarkdownFiles(full, rootDir)))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      results.push(path.relative(rootDir, full).replace(/\\/g, '/'))
    }
  }
  return results.sort((a, b) => a.localeCompare(b))
}

function buildImportPlan(files: readonly string[]): {
  entries: { rel: string; targetPath: string }[]
  collisions: string[]
} {
  const seen = new Map<string, string>()
  const collisions: string[] = []
  const entries: { rel: string; targetPath: string }[] = []

  for (const rel of files) {
    const targetPath = rel.includes('/') ? rel : `imported/${rel}`
    const key = targetPath.toLowerCase()
    const existing = seen.get(key)
    if (existing) {
      collisions.push(`${existing} and ${rel} -> ${targetPath}`)
      continue
    }
    seen.set(key, rel)
    entries.push({ rel, targetPath })
  }

  return { entries, collisions }
}

export async function exportAkitaMemory(
  config: AiMemoryProviderConfig,
  request: AiMemoryExportRequest
): Promise<AiMemoryExportResult> {
  if (request.format === 'okf-archive') {
    const cli = await runAkitaCli(config, [
      'export-okf',
      '--workspace',
      request.workspace,
      '--project',
      request.project,
      '-o',
      request.destinationPath
    ])
    return {
      ok: cli.ok,
      outputPath: request.destinationPath,
      message: cli.ok ? cli.stdout || 'OKF bundle exported.' : cli.stderr || 'Export failed.'
    }
  }

  if (request.format === 'backup-archive') {
    const cli = await runAkitaCli(config, ['backup', '--to', request.destinationPath])
    return {
      ok: cli.ok,
      outputPath: request.destinationPath,
      message: cli.ok ? cli.stdout || 'Full backup exported.' : cli.stderr || 'Backup failed.'
    }
  }

  const pages = await listAkitaPages(config, request.workspace, request.project)
  await mkdir(request.destinationPath, { recursive: true })
  let exportedCount = 0
  for (const page of pages) {
    const detail = await readAkitaPage(config, request.workspace, request.project, page.path)
    const safeRel = page.path.replace(/^\/+/, '').replace(/\.\./g, '')
    const target = path.join(request.destinationPath, safeRel)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, detail.rawMarkdown || detail.content, 'utf8')
    exportedCount += 1
  }
  return {
    ok: true,
    outputPath: request.destinationPath,
    exportedCount,
    message: `Exported ${exportedCount} markdown pages.`
  }
}

export async function importAkitaMemory(
  config: AiMemoryProviderConfig,
  request: AiMemoryImportRequest
): Promise<AiMemoryImportResult> {
  const files = await collectMarkdownFiles(request.sourcePath, request.sourcePath)
  const { entries, collisions } = buildImportPlan(files)
  if (collisions.length > 0) {
    return {
      ok: false,
      importedCount: 0,
      message: `Import aborted due to ${collisions.length} destination path collision(s).`,
      output: collisions.join('\n')
    }
  }

  if (request.dryRun) {
    return {
      ok: true,
      importedCount: entries.length,
      message: `Dry run: ${entries.length} markdown files ready to import.`,
      output: entries
        .slice(0, 30)
        .map((entry) => `${entry.rel} -> ${entry.targetPath}`)
        .join('\n')
    }
  }

  let importedCount = 0
  for (const entry of entries) {
    const content = await readFile(path.join(request.sourcePath, entry.rel), 'utf8')
    await writeAkitaPage(config, {
      workspace: request.workspace,
      project: request.project,
      path: entry.targetPath,
      title: inferTitleFromPath(entry.rel),
      content,
      pinned: request.pinned
    })
    importedCount += 1
  }
  return {
    ok: true,
    importedCount,
    message: `Imported ${importedCount} markdown pages.`
  }
}

function buildMaintenanceArgs(
  action: AiMemoryMaintenanceAction,
  workspace: string,
  project: string
): string[] {
  if (action === 'compact') {
    return ['compact', '--confirm']
  }
  return [action, '--workspace', workspace, '--project', project]
}

export async function runAkitaMaintenance(
  config: AiMemoryProviderConfig,
  workspace: string,
  project: string,
  action: AiMemoryMaintenanceAction
): Promise<AiMemoryMaintenanceResult> {
  const args = buildMaintenanceArgs(action, workspace, project)
  const cli = await runAkitaCli(config, args, { timeoutMs: 120_000 })
  return {
    ok: cli.ok,
    action,
    message: cli.ok ? `${action} completed.` : cli.stderr || `${action} failed.`,
    output: cli.stdout || cli.stderr
  }
}
