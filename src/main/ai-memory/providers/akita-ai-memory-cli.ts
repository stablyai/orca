import { access, readFile, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { runProcess } from '@orca/process-host'
import type { AiMemoryProviderConfig } from '../../../shared/ai-memory/ai-memory-types'
import type { DetectedRepoMarker } from '../ai-memory-provider'
import { isRecord, normalizeServerUrl } from './akita-ai-memory-http'

const MARKER_FILENAME = '.ai-memory.toml'
const DEFAULT_CLI_TIMEOUT_MS = 60_000

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

export function getDefaultAkitaDataDir(): string {
  if (process.env.AI_MEMORY_DATA_DIR?.trim()) {
    return process.env.AI_MEMORY_DATA_DIR.trim()
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'ai-memory')
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'ai-memory')
  }
  const xdg = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share')
  return path.join(xdg, 'ai-memory')
}

export async function detectAkitaBinaryPath(dataDir: string): Promise<string> {
  const exeName = process.platform === 'win32' ? 'ai-memory.exe' : 'ai-memory'
  const localAppData =
    process.platform === 'win32'
      ? (process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'))
      : null
  const candidates = [
    path.join(dataDir, 'bin', exeName),
    ...(localAppData ? [path.join(localAppData, 'Programs', 'ai-memory', exeName)] : []),
    path.join(os.homedir(), '.local', 'bin', exeName),
    path.join(os.homedir(), '.cargo', 'bin', exeName),
    ...(process.platform === 'win32'
      ? []
      : ['/usr/local/bin/ai-memory', '/opt/homebrew/bin/ai-memory'])
  ]
  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      return candidate
    }
  }
  return exeName
}

export async function detectAkitaServerUrl(dataDir: string): Promise<string> {
  if (process.env.AI_MEMORY_SERVER_URL?.trim()) {
    return normalizeServerUrl(process.env.AI_MEMORY_SERVER_URL)
  }

  // Check Windows Task Scheduler start-server.ps1 if present (may specify custom --bind).
  const startScript = path.join(dataDir, 'bin', 'start-server.ps1')
  try {
    const scriptText = await readFile(startScript, 'utf8')
    const bindMatch = scriptText.match(/--bind\s+["']?([^\s"']+)["']?/)
    if (bindMatch?.[1]) {
      return normalizeServerUrl(bindMatch[1])
    }
  } catch {
    // No start-server script; continue to config.toml.
  }

  const configTomlPath = path.join(dataDir, 'config.toml')
  try {
    const tomlText = await readFile(configTomlPath, 'utf8')
    const parsed = parseToml(tomlText)
    if (typeof parsed.server_url === 'string' && parsed.server_url.trim()) {
      return normalizeServerUrl(parsed.server_url)
    }
    if (typeof parsed.bind === 'string' && parsed.bind.trim()) {
      return normalizeServerUrl(parsed.bind)
    }
  } catch {
    // Fall back to ai-memory default bind address.
  }

  return 'http://127.0.0.1:49374'
}

export type AkitaCliResult = {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
}

export async function runAkitaCli(
  config: AiMemoryProviderConfig,
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {}
): Promise<AkitaCliResult> {
  const binary = config.binaryPath.trim() || (await detectAkitaBinaryPath(config.dataDir))
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (config.dataDir.trim()) {
    env.AI_MEMORY_DATA_DIR = config.dataDir.trim()
  }
  if (config.serverUrl.trim()) {
    env.AI_MEMORY_SERVER_URL = normalizeServerUrl(config.serverUrl)
  }
  if (config.authToken?.trim()) {
    env.AI_MEMORY_AUTH_TOKEN = config.authToken.trim()
  }

  try {
    const result = await runProcess(
      {
        program: binary,
        args,
        cwd: options.cwd,
        env,
        timeoutMs: options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
      },
      'tail'
    )
    return {
      ok: result.code === 0 && !result.timedOut,
      code: result.code,
      stdout: result.stdout.trim(),
      stderr: result.stderr.trim()
    }
  } catch (error) {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function readAkitaRepoMarker(repoPath: string): Promise<DetectedRepoMarker | null> {
  const homeDir = path.resolve(os.homedir()).toLowerCase()
  let currentDir = path.resolve(repoPath)

  while (true) {
    const markerPath = path.join(currentDir, MARKER_FILENAME)
    try {
      const raw = await readFile(markerPath, 'utf8')
      const parsed = parseToml(raw)
      if (isRecord(parsed)) {
        const project =
          typeof parsed.project === 'string' && parsed.project.trim() ? parsed.project.trim() : null
        if (project) {
          const workspace =
            typeof parsed.workspace === 'string' && parsed.workspace.trim()
              ? parsed.workspace.trim()
              : 'default'
          return { workspace, project, markerPath }
        }
      }
    } catch {
      // No marker at this level; keep walking up like ai-memory natively does.
    }

    if (currentDir.toLowerCase() === homeDir) {
      return null
    }
    const parentDir = path.dirname(currentDir)
    if (parentDir === currentDir) {
      return null
    }
    currentDir = parentDir
  }
}

function scanTomlRootLines(lines: string[]): { firstTableIdx: number; inMultiline: boolean[] } {
  let multilineDelim: '"""' | "'''" | null = null
  const inMultiline: boolean[] = []
  let firstTableIdx = -1

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    inMultiline.push(multilineDelim !== null)
    if (!multilineDelim && /^\s*\[/.test(line)) {
      firstTableIdx = i
      break
    }
    let idx = 0
    while (idx < line.length) {
      if (multilineDelim === '"""') {
        if (line[idx] === '\\') {
          idx += 2
          continue
        }
        if (line.startsWith('"""', idx)) {
          multilineDelim = null
          idx += 3
          continue
        }
        idx += 1
      } else if (multilineDelim === "'''") {
        const end = line.indexOf("'''", idx)
        if (end === -1) {
          break
        }
        multilineDelim = null
        idx = end + 3
      } else if (line[idx] === '#') {
        break
      } else if (line.startsWith('"""', idx)) {
        multilineDelim = '"""'
        idx += 3
      } else if (line.startsWith("'''", idx)) {
        multilineDelim = "'''"
        idx += 3
      } else if (line[idx] === '"' || line[idx] === "'") {
        const quote = line[idx]
        idx += 1
        while (idx < line.length && line[idx] !== quote) {
          if (quote === '"' && line[idx] === '\\') {
            idx += 1
          }
          idx += 1
        }
        idx += 1
      } else {
        idx += 1
      }
    }
  }
  return { firstTableIdx, inMultiline }
}

export async function writeAkitaRepoMarker(
  repoPath: string,
  workspace: string,
  project: string
): Promise<string> {
  const markerPath = path.join(repoPath, MARKER_FILENAME)
  let existing = ''
  try {
    existing = await readFile(markerPath, 'utf8')
  } catch {
    existing = ''
  }

  const lines = existing ? existing.split(/\r?\n/) : []
  const { firstTableIdx, inMultiline } = scanTomlRootLines(lines)
  const rootEnd = firstTableIdx === -1 ? lines.length : firstTableIdx
  const rootLines = lines.slice(0, rootEnd)
  const rootInMultiline = inMultiline.slice(0, rootEnd)
  const restLines = lines.slice(rootEnd)

  const updateRootKey = (key: string, value: string): void => {
    const escaped = JSON.stringify(value)
    const keyPattern = new RegExp(`^\\s*(?:${key}|"${key}"|'${key}')\\s*=`)
    const matchingIndices: number[] = []
    for (let i = 0; i < rootLines.length; i += 1) {
      if (!rootInMultiline[i] && keyPattern.test(rootLines[i] ?? '')) {
        matchingIndices.push(i)
      }
    }
    if (matchingIndices.length > 0) {
      rootLines[matchingIndices[0]] = `${key} = ${escaped}`
      for (let i = matchingIndices.length - 1; i >= 1; i -= 1) {
        rootLines.splice(matchingIndices[i], 1)
        rootInMultiline.splice(matchingIndices[i], 1)
      }
    } else {
      rootLines.unshift(`${key} = ${escaped}`)
      rootInMultiline.unshift(false)
    }
  }

  updateRootKey('project', project)
  updateRootKey('workspace', workspace)
  const content = `${[...rootLines, ...restLines].join('\n').replace(/\n+$/, '')}\n`
  await writeFile(markerPath, content, 'utf8')
  return markerPath
}

export async function removeAkitaRepoMarker(repoPath: string): Promise<void> {
  const markerPath = path.join(repoPath, MARKER_FILENAME)
  try {
    await unlink(markerPath)
  } catch {
    // Ignore if already absent.
  }
}
