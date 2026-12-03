import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import { runProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'

type JsonObjectFile = { text: string | null; config: Record<string, unknown> }

async function readJsonObject(path: string): Promise<JsonObjectFile | null> {
  let text: string
  try {
    text = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { text: null, config: {} } : null
  }
  const errors: ParseError[] = []
  const config: unknown = parse(text, errors)
  return errors.length === 0 && isPlainObject(config) ? { text, config } : null
}

async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tempPath = join(
    dir,
    `.config.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

/** Mirrors Freehand's `session.project_key(cwd)`: git toplevel of resolved cwd, else resolved cwd. */
export async function resolveFreehandProjectKey(workspacePath: string): Promise<string> {
  let canonicalPath = resolve(workspacePath)
  try {
    canonicalPath = await realpath(workspacePath)
  } catch {
    // Missing paths keep their resolved spelling.
  }
  try {
    const result = await runProcess({
      program: 'git',
      args: ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'],
      cwd: canonicalPath,
      timeoutMs: 2_000
    })
    const gitRoot = result.code === 0 ? result.stdout.trim() : ''
    if (gitRoot) {
      try {
        return await realpath(gitRoot)
      } catch {
        return gitRoot
      }
    }
  } catch {
    // Non-git folders or missing git fall back to the resolved folder path.
  }
  return canonicalPath
}

export function getFreehandHomeDir(env: Record<string, string | undefined>, home: string): string {
  const explicit = env.FREEHAND_HOME?.trim()
  return explicit ? resolve(explicit) : join(home, '.freehand')
}

/** Pre-trust a workspace in `$FREEHAND_HOME/config.json` (`projects[projectKey] = "trusted"`). */
export async function markFreehandWorkspaceTrusted(
  workspacePath: string,
  env: Record<string, string | undefined>,
  home: string
): Promise<void> {
  const projectKey = await resolveFreehandProjectKey(workspacePath)
  const configPath = join(getFreehandHomeDir(env, home), 'config.json')
  const file = await readJsonObject(configPath)
  if (!file) {
    return
  }
  const existingProjects = isPlainObject(file.config.projects) ? file.config.projects : null
  const currentLevel = existingProjects?.[projectKey]
  // Respect an explicit user decision (`trusted` or `untrusted`).
  if (currentLevel === 'trusted' || currentLevel === 'untrusted') {
    return
  }
  const text = file.text ?? '{}'
  const edits = modify(text, ['projects', projectKey], 'trusted', {
    formattingOptions: { insertSpaces: true, tabSize: 1 }
  })
  await writeTextAtomic(configPath, `${applyEdits(text, edits).trimEnd()}\n`)
}
