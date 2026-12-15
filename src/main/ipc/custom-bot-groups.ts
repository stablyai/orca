import { BrowserWindow, ipcMain } from 'electron'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createDefaultCustomBotGroupsConfig,
  sanitizeCustomBotGroupsConfig,
  type CustomBotGroupsConfig,
  type CustomBotGroupsReadResult
} from '../../shared/bots/custom-bot-groups'

let registered = false
let watcher: FSWatcher | null = null
let watcherTargetDir: string | null = null
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let lastBroadcastSnapshot: string | null = null

function getConfigPath(): string {
  const override = process.env.ORCA_BOT_GROUPS_CONFIG?.trim()
  if (override) {
    return override
  }
  return join(homedir(), '.orca', 'bot-groups', 'config.json')
}

function readConfigResult(): CustomBotGroupsReadResult {
  const configPath = getConfigPath()
  if (!existsSync(configPath)) {
    return {
      config: createDefaultCustomBotGroupsConfig(),
      configPath
    }
  }
  try {
    const raw = readFileSync(configPath, 'utf8')
    return {
      config: sanitizeCustomBotGroupsConfig(JSON.parse(raw)),
      configPath
    }
  } catch {
    return {
      config: createDefaultCustomBotGroupsConfig(),
      configPath
    }
  }
}

function saveConfigAtomic(input: CustomBotGroupsConfig): CustomBotGroupsReadResult {
  const configPath = getConfigPath()
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  const sanitized: CustomBotGroupsConfig = {
    ...sanitizeCustomBotGroupsConfig(input),
    updatedAt: Date.now()
  }
  const serialized = `${JSON.stringify(sanitized, null, 2)}\n`
  const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`
  let renamed = false
  try {
    writeFileSync(tmpPath, serialized, 'utf8')
    renameSync(tmpPath, configPath)
    renamed = true
  } finally {
    if (!renamed) {
      try {
        if (existsSync(tmpPath)) {
          unlinkSync(tmpPath)
        }
      } catch {
        // Ignore cleanup failures for partial temporary files.
      }
    }
  }
  lastBroadcastSnapshot = JSON.stringify(sanitized)
  ensureWatcher()
  return { config: sanitized, configPath }
}

function broadcastChange(payload: CustomBotGroupsReadResult): void {
  lastBroadcastSnapshot = JSON.stringify(payload.config)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('customBotGroups:changed', payload)
    }
  }
}

function scheduleConfigBroadcast(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    const next = readConfigResult()
    const snapshot = JSON.stringify(next.config)
    if (snapshot !== lastBroadcastSnapshot) {
      broadcastChange(next)
    }
  }, 200)
}

function stopWatcher(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (watcher) {
    try {
      watcher.close()
    } catch {
      // Ignore close failures during shutdown.
    }
    watcher = null
    watcherTargetDir = null
  }
}

function findNearestExistingDirectory(targetDir: string): string | null {
  let current = targetDir
  while (current) {
    if (existsSync(current)) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
  return null
}

function ensureWatcher(): void {
  const configDir = dirname(getConfigPath())
  const watchDir = findNearestExistingDirectory(configDir)
  if (!watchDir) {
    return
  }
  if (watcher && watcherTargetDir === watchDir) {
    return
  }
  stopWatcher()
  const watchingExactDir = watchDir === configDir
  try {
    watcherTargetDir = watchDir
    watcher = watch(watchDir, (_eventType, filename) => {
      if (!watchingExactDir) {
        if (existsSync(configDir)) {
          ensureWatcher()
          scheduleConfigBroadcast()
        }
        return
      }
      if (filename && !String(filename).endsWith('.json')) {
        return
      }
      scheduleConfigBroadcast()
    })
  } catch {
    watcher = null
    watcherTargetDir = null
  }
}

export function registerCustomBotGroupsHandlers(): void {
  if (registered) {
    return
  }
  registered = true

  ipcMain.handle('customBotGroups:read', () => {
    ensureWatcher()
    const result = readConfigResult()
    lastBroadcastSnapshot = JSON.stringify(result.config)
    return result
  })

  ipcMain.handle('customBotGroups:save', (_event, rawConfig: unknown) => {
    const result = saveConfigAtomic(sanitizeCustomBotGroupsConfig(rawConfig))
    broadcastChange(result)
    return result
  })

  ensureWatcher()
  process.once('exit', stopWatcher)
}
