import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { InvalidOpenCodeTuiConfigError } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-config-registration'
import { resolveOpenCodeTuiSource } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'

async function resolveCanonicalPluginWritePathAsync(pluginPath: string): Promise<string> {
  try {
    const info = await lstat(pluginPath)
    if (!info.isSymbolicLink()) {
      return pluginPath
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return pluginPath
    }
    throw error
  }
  try {
    return await realpath(pluginPath)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return pluginPath
    }
    throw error
  }
}

async function writeAtomicFileAsync(targetPath: string, content: string): Promise<void> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true })
  let existingMode: number | undefined
  try {
    existingMode = (await stat(targetPath)).mode & 0o777
  } catch {}
  const tmpPath = join(dir, `.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: existingMode })
    if (existingMode !== undefined) {
      await chmod(tmpPath, existingMode)
    }
    await renameFileWithWindowsRetryAsync(tmpPath, targetPath)
  } catch (error) {
    await unlink(tmpPath).catch(() => {})
    throw error
  }
}

export async function writeCanonicalOpenCodeFileIfStaleAsync(
  pluginPath: string,
  source: string
): Promise<void> {
  const existing = await readFile(pluginPath, 'utf8').catch(() => null)
  if (existing === source) {
    return
  }
  const target = await resolveCanonicalPluginWritePathAsync(pluginPath)
  await writeAtomicFileAsync(target, source)
}

async function registerOpenCodeTuiPluginAsync(
  configDir: string,
  entry: string,
  pathExists: (path: string) => Promise<boolean>
): Promise<void> {
  let configPath = join(configDir, 'tui.json')
  for (const name of ['tui.jsonc', 'tui.json']) {
    const candidate = join(configDir, name)
    if (await pathExists(candidate)) {
      configPath = candidate
      break
    }
  }
  const text = (await readFile(configPath, 'utf8').catch(() => null)) ?? '{}\n'
  const errors: ParseError[] = []
  const config: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || typeof config !== 'object' || !config || Array.isArray(config)) {
    throw new InvalidOpenCodeTuiConfigError('Cannot register OpenCode TUI plugin in invalid config')
  }
  const previous = 'plugin' in config ? config.plugin : undefined
  if (previous !== undefined && !Array.isArray(previous)) {
    throw new InvalidOpenCodeTuiConfigError(
      'Cannot register OpenCode TUI plugin in invalid plugin list'
    )
  }
  const plugins = [...(previous ?? [])]
  const plugin = pathToFileURL(entry).href
  if (!plugins.includes(plugin)) {
    plugins.push(plugin)
  }
  const updated = applyEdits(
    text,
    modify(text, ['plugin'], plugins, {
      formattingOptions: { tabSize: 2, insertSpaces: true }
    })
  )
  if (updated === text) {
    return
  }
  const target = await resolveCanonicalPluginWritePathAsync(configPath)
  await writeAtomicFileAsync(target, updated)
}

export async function writeOpenCodeTuiPluginDirectoryAsync(
  pluginsDir: string,
  directoryName: string,
  source: string,
  pathExists: (path: string) => Promise<boolean>
): Promise<void> {
  const entry = join(pluginsDir, directoryName, 'tui.js')
  const { tuiSource, isDerived } = resolveOpenCodeTuiSource(source, directoryName)
  await writeCanonicalOpenCodeFileIfStaleAsync(entry, tuiSource)
  if (isDerived) {
    try {
      await registerOpenCodeTuiPluginAsync(dirname(pluginsDir), entry, pathExists)
    } catch (error) {
      if (!(error instanceof InvalidOpenCodeTuiConfigError)) {
        throw error
      }
      console.warn('[OpenCode] Failed to register TUI status plugin:', entry, error)
    }
  }
}
