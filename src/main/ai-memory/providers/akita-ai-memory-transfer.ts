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
  return results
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
  if (request.format === 'backup-archive') {
    const cli = await runAkitaCli(config, ['restore', '--from', request.sourcePath])
    return {
      ok: cli.ok,
      message: cli.ok ? 'Backup restored.' : cli.stderr || 'Restore failed.',
      output: cli.stdout || cli.stderr
    }
  }

  if (request.format === 'claude-memory' || request.format === 'omc-wiki') {
    const args = [
      'import',
      '--source',
      request.format,
      '--workspace',
      request.workspace,
      '--project',
      request.project,
      '--path',
      request.sourcePath
    ]
    if (request.dryRun) {
      args.push('--dry-run')
    }
    if (request.pinned) {
      args.push('--pinned')
    }
    const cli = await runAkitaCli(config, args)
    return {
      ok: cli.ok,
      message: cli.ok ? 'Import completed.' : cli.stderr || 'Import failed.',
      output: cli.stdout || cli.stderr
    }
  }

  if (request.format === 'markdown-folder') {
    const files = await collectMarkdownFiles(request.sourcePath, request.sourcePath)
    if (request.dryRun) {
      return {
        ok: true,
        importedCount: files.length,
        message: `Dry run: ${files.length} markdown files ready to import.`,
        output: files.slice(0, 30).join('\n')
      }
    }
    let importedCount = 0
    for (const rel of files) {
      const content = await readFile(path.join(request.sourcePath, rel), 'utf8')
      const targetPath = rel.includes('/') ? rel : `imported/${rel}`
      await writeAkitaPage(config, {
        workspace: request.workspace,
        project: request.project,
        path: targetPath,
        title: inferTitleFromPath(rel),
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

  const cli = await runAkitaCli(config, [
    'import',
    '--source',
    'omc-wiki',
    '--workspace',
    request.workspace,
    '--project',
    request.project,
    '--path',
    request.sourcePath
  ])
  return {
    ok: cli.ok,
    message: cli.ok ? 'Archive imported.' : cli.stderr || 'Import failed.',
    output: cli.stdout || cli.stderr
  }
}

export async function runAkitaMaintenance(
  config: AiMemoryProviderConfig,
  workspace: string,
  project: string,
  action: AiMemoryMaintenanceAction
): Promise<AiMemoryMaintenanceResult> {
  const cli = await runAkitaCli(config, [action, '--workspace', workspace, '--project', project], {
    timeoutMs: 120_000
  })
  return {
    ok: cli.ok,
    action,
    message: cli.ok ? `${action} completed.` : cli.stderr || `${action} failed.`,
    output: cli.stdout || cli.stderr
  }
}
