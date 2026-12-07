import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  isCliVaultAccessMode,
  isCliVaultProviderId,
  type CliVaultAuditRecord,
  type CliVaultCustomConfig,
  type CliVaultEntry,
  type CliVaultSaveResult,
  type CliVaultStatus,
  type CliVaultStoreResult
} from '../../../shared/cli-vault/cli-vault-types'
import type { AgentSecretSandboxStatus } from '../../../shared/agent-secrets/agent-secret-sandbox'
import { normalizeVaultScope } from '../../../shared/agent-secrets/vault-scope'
import type { PickDotenvFileResult } from '../../../preload/api/cli-vault/cli-vault-api'
import type { AgentSecretShieldConfig } from '../../../shared/agent-secrets/file-protection-rules'
import {
  refreshAgentSecretShieldRuntime,
  setAgentSecretShieldEnabled,
  updateAgentSecretShieldConfig
} from '../../cli-vault/agent-secret-shield-runtime'
import { apiKeysDirectory } from '../../api-keys/api-key-store'
import { getBrowserPasswordVaultProfileDirectory } from '../../browser-passwords/browser-password-vault-directory'
import { confirmBrowserPasswordOwner } from '../../browser-passwords/browser-password-reauth'
import { cliVaultAuditLog } from '../../cli-vault/cli-vault-audit-log'
import { defaultCliVaultRunnerDeps } from '../../cli-vault/cli-vault-runner'
import {
  importHostCliProfile,
  resyncHostCliProfile,
  signInCliProfile
} from '../../cli-vault/cli-vault-enroll'
import { cliVaultDirectory, cliVaultStore } from '../../cli-vault/cli-vault-store'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'

const UNTRUSTED = {
  ok: false,
  reason: 'unavailable',
  message: 'Not available here.'
} as const

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? { ...raw } : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.filter((item): item is string => typeof item === 'string')
}

function asCustomConfig(value: unknown): CliVaultCustomConfig | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const rec = asRecord(value)
  const binary = asString(rec.binary).trim()
  const nativePath = asString(rec.nativePath).trim()
  if (!binary && !nativePath) {
    return undefined
  }
  return {
    binary,
    nativePath,
    ...(asString(rec.configEnvVar).trim()
      ? { configEnvVar: asString(rec.configEnvVar).trim() }
      : {}),
    ...(asString(rec.materializedSubdir).trim()
      ? { materializedSubdir: asString(rec.materializedSubdir).trim() }
      : {}),
    ...(asStringArray(rec.readonlySubcommands)
      ? { readonlySubcommands: asStringArray(rec.readonlySubcommands) }
      : {}),
    ...(asStringArray(rec.deniedSubcommands)
      ? { deniedSubcommands: asStringArray(rec.deniedSubcommands) }
      : {})
  }
}

function handle<T>(
  ipc: IpcHandleRegistrar,
  channel: string,
  handler: (raw: Record<string, unknown>) => T | Promise<T>,
  untrusted: T
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(channel)
  }
  ipc.handle(channel, (event: IpcMainInvokeEvent, raw: unknown) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return untrusted
    }
    return handler(asRecord(raw))
  })
}

function vaultDirs(): string[] {
  const dirs: string[] = []
  try {
    dirs.push(cliVaultDirectory())
    dirs.push(apiKeysDirectory())
    const profileDir = getBrowserPasswordVaultProfileDirectory()
    if (profileDir) {
      dirs.push(profileDir)
    }
  } catch {
    // Ignore when app path isn't ready.
  }
  return dirs
}

const UNTRUSTED_SHIELD_STATUS: AgentSecretSandboxStatus = {
  available: false,
  backend: 'none',
  platform: process.platform,
  pidIsolation: false,
  hiddenPaths: [],
  detail: 'Not available here.',
  enabled: false
}

export function registerCliVaultIpcHandlers(ipc: IpcHandleRegistrar): void {
  handle<CliVaultStatus>(ipc, 'cliVault:getStatus', () => cliVaultStore().status(), {
    available: false,
    reason: 'Not available here.'
  })

  handle<AgentSecretSandboxStatus>(
    ipc,
    'cliVault:getShieldStatus',
    () => refreshAgentSecretShieldRuntime(vaultDirs()),
    UNTRUSTED_SHIELD_STATUS
  )

  handle<AgentSecretSandboxStatus>(
    ipc,
    'cliVault:setShieldEnabled',
    (raw) => setAgentSecretShieldEnabled(raw.enabled === true, vaultDirs()),
    UNTRUSTED_SHIELD_STATUS
  )

  handle<AgentSecretSandboxStatus>(
    ipc,
    'cliVault:updateShieldConfig',
    (raw) => updateAgentSecretShieldConfig(raw as Partial<AgentSecretShieldConfig>, vaultDirs()),
    UNTRUSTED_SHIELD_STATUS
  )

  handle<PickDotenvFileResult>(
    ipc,
    'cliVault:pickDotenvFile',
    async () => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const dialogOptions: Electron.OpenDialogOptions = {
        title: 'Select .env file to import',
        properties: ['openFile', 'showHiddenFiles']
      }
      const picked = parent
        ? await dialog.showOpenDialog(parent, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions)
      if (picked.canceled || picked.filePaths.length === 0) {
        return { canceled: true }
      }
      const filePath = picked.filePaths[0]
      const content = await fs.readFile(filePath, 'utf8')
      return {
        canceled: false,
        filePath,
        folderPath: path.dirname(filePath),
        content
      }
    },
    { canceled: true }
  )

  handle<CliVaultStoreResult<CliVaultEntry[]>>(
    ipc,
    'cliVault:list',
    () => cliVaultStore().list(),
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:importFromHost',
    async (raw) => {
      if (!isCliVaultProviderId(raw.provider)) {
        return { ok: false, reason: 'invalid', message: 'Unsupported CLI provider.' }
      }
      const owner = await confirmBrowserPasswordOwner(
        `import ${raw.provider.toUpperCase()} CLI credentials into Orca vault`
      )
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return importHostCliProfile(defaultCliVaultRunnerDeps(), {
        name: asString(raw.name),
        provider: raw.provider,
        accountLabel: asString(raw.accountLabel) || undefined,
        defaultArgs: asStringArray(raw.defaultArgs),
        accessMode: isCliVaultAccessMode(raw.accessMode) ? raw.accessMode : 'allow-readonly',
        dailyLimit:
          typeof raw.dailyLimit === 'number' || raw.dailyLimit === null
            ? raw.dailyLimit
            : undefined,
        scope: raw.scope !== undefined ? normalizeVaultScope(raw.scope) : undefined,
        customConfig: asCustomConfig(raw.customConfig),
        removeSourceAfterImport: raw.removeSourceAfterImport === true
      })
    },
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:signIn',
    async (raw) => {
      if (!isCliVaultProviderId(raw.provider)) {
        return { ok: false, reason: 'invalid', message: 'Unsupported CLI provider.' }
      }
      const owner = await confirmBrowserPasswordOwner(
        `sign in to ${raw.provider.toUpperCase()} CLI inside Orca vault`
      )
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return signInCliProfile(defaultCliVaultRunnerDeps(), {
        name: asString(raw.name),
        provider: raw.provider,
        accountLabel: asString(raw.accountLabel) || undefined,
        defaultArgs: asStringArray(raw.defaultArgs),
        accessMode: isCliVaultAccessMode(raw.accessMode) ? raw.accessMode : 'allow-readonly',
        dailyLimit:
          raw.dailyLimit === null || typeof raw.dailyLimit === 'number'
            ? raw.dailyLimit
            : undefined,
        scope: raw.scope !== undefined ? normalizeVaultScope(raw.scope) : undefined
      })
    },
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:update',
    async (raw) => {
      if (!isCliVaultAccessMode(raw.accessMode)) {
        return { ok: false, reason: 'invalid', message: 'Invalid access mode.' }
      }
      const owner = await confirmBrowserPasswordOwner('update CLI vault access rules')
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return cliVaultStore().update({
        id: asString(raw.id),
        name: asString(raw.name),
        accountLabel: asString(raw.accountLabel) || undefined,
        defaultArgs: asStringArray(raw.defaultArgs),
        accessMode: raw.accessMode,
        dailyLimit:
          typeof raw.dailyLimit === 'number' || raw.dailyLimit === null ? raw.dailyLimit : null,
        scope: raw.scope !== undefined ? normalizeVaultScope(raw.scope) : undefined,
        customConfig: asCustomConfig(raw.customConfig)
      })
    },
    UNTRUSTED
  )

  handle<CliVaultSaveResult>(
    ipc,
    'cliVault:resyncFromHost',
    async (raw) => {
      const owner = await confirmBrowserPasswordOwner(
        're-import CLI credentials from your home folder into Orca vault'
      )
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return resyncHostCliProfile(
        defaultCliVaultRunnerDeps(),
        asString(raw.id),
        raw.removeSourceAfterImport === true
      )
    },
    UNTRUSTED
  )

  handle<CliVaultStoreResult<true>>(
    ipc,
    'cliVault:delete',
    async (raw) => {
      const owner = await confirmBrowserPasswordOwner('delete vaulted CLI credentials')
      if (!owner) {
        return { ok: false, reason: 'unavailable', message: 'Could not confirm it is you.' }
      }
      return cliVaultStore().delete(asString(raw.id))
    },
    UNTRUSTED
  )

  handle<CliVaultAuditRecord[] | null>(
    ipc,
    'cliVault:listAudit',
    async (raw) => {
      const entryId = asString(raw.entryId)
      return cliVaultAuditLog().read(entryId ? { entryId } : {})
    },
    null
  )
}
