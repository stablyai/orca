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
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let ignoreWatchUntil = 0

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
  const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`
  ignoreWatchUntil = Date.now() + 800
  writeFileSync(tmpPath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8')
  try {
    renameSync(tmpPath, configPath)
  } catch {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Ignore cleanup failures after atomic rename fallback.
    }
    writeFileSync(configPath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8')
  }
  ensureWatcher()
  return { config: sanitized, configPath }
}

function broadcastChange(payload: CustomBotGroupsReadResult): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('customBotGroups:changed', payload)
    }
  }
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
  }
}

function ensureWatcher(): void {
  if (watcher) {
    return
  }
  const dir = dirname(getConfigPath())
  if (!existsSync(dir)) {
    return
  }
  try {
    watcher = watch(dir, (_eventType, filename) => {
      if (Date.now() < ignoreWatchUntil) {
        return
      }
      if (filename && !String(filename).endsWith('.json')) {
        return
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        broadcastChange(readConfigResult())
      }, 200)
    })
  } catch {
    watcher = null
  }
}

export function registerCustomBotGroupsHandlers(): void {
  if (registered) {
    return
  }
  registered = true

  ipcMain.handle('customBotGroups:read', () => {
    ensureWatcher()
    return readConfigResult()
  })

  ipcMain.handle('customBotGroups:save', (_event, rawConfig: unknown) => {
    const result = saveConfigAtomic(sanitizeCustomBotGroupsConfig(rawConfig))
    broadcastChange(result)
    return result
  })

  ensureWatcher()
  process.once('exit', stopWatcher)
}
