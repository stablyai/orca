import { resolve, posix } from 'node:path'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import type { ClaudeCliLaunch } from './claude-cli-flag-support'

const MAX_ACCOUNTS = 256

export type ClaudeAccountLaunch = Pick<
  ClaudeCliLaunch,
  'env' | 'hostKey' | 'accountConfigDir' | 'cwd'
>

export function normalizedClaudeAccountFolder(launch: ClaudeAccountLaunch): string {
  const folder = (launch.accountConfigDir || defaultClaudeConfigDir(launch.env)).trim()
  const path = launch.hostKey ? posix.resolve(launch.cwd, folder) : resolve(launch.cwd, folder)
  const normalized = !launch.hostKey && process.platform === 'win32' ? path.toLowerCase() : path
  return normalized.replace(/[\\/]+$/, '') || normalized
}

export function claudeAccountKey(launch: ClaudeAccountLaunch): string {
  return JSON.stringify([launch.hostKey ?? 'local', normalizedClaudeAccountFolder(launch)])
}

type AccountRefusalRecord = {
  hostKey: string
  folder: string
  options: Map<string, number>
}

/** Managed-settings refusals per host and config folder; each one is trusted for `ttlMs`. */
export function createClaudeAccountRefusals(deps: { now: () => number; ttlMs: number }) {
  const byAccount = new Map<string, AccountRefusalRecord>()
  return {
    /** True only while the refusal is fresh, so a lifted policy gets retried after `ttlMs`. */
    refused: (launch: ClaudeAccountLaunch, option: string): boolean => {
      const expiresAt = byAccount.get(claudeAccountKey(launch))?.options.get(option)
      return expiresAt !== undefined && deps.now() < expiresAt
    },
    /** Also true after expiry: an unproven lift must not make a terminal launch fail again. */
    everRefused: (launch: ClaudeAccountLaunch, options: readonly string[]): boolean => {
      const refused = byAccount.get(claudeAccountKey(launch))?.options
      return options.some((option) => refused?.has(option) === true)
    },
    /** All folders on this host with a remembered refusal for any of `options`. */
    everRefusedFolders: (hostKey: string | undefined, options: readonly string[]): string[] => {
      const targetHost = hostKey ?? 'local'
      const folders: string[] = []
      for (const record of byAccount.values()) {
        if (record.hostKey === targetHost && options.some((option) => record.options.has(option))) {
          folders.push(record.folder)
        }
      }
      return folders
    },
    remember: (launch: ClaudeAccountLaunch, options: readonly string[]): void => {
      const account = claudeAccountKey(launch)
      const folder = normalizedClaudeAccountFolder(launch)
      const record = byAccount.get(account) ?? {
        hostKey: launch.hostKey ?? 'local',
        folder,
        options: new Map<string, number>()
      }
      byAccount.delete(account)
      byAccount.set(account, record)
      for (const stale of byAccount.keys()) {
        if (byAccount.size <= MAX_ACCOUNTS) {
          break
        }
        byAccount.delete(stale)
      }
      const expiresAt = deps.now() + deps.ttlMs
      options.forEach((option) => record.options.set(option, expiresAt))
    },
    forget: (launch: ClaudeAccountLaunch, options: readonly string[]): void => {
      const account = claudeAccountKey(launch)
      const record = byAccount.get(account)
      if (!record) {
        return
      }
      options.forEach((option) => record.options.delete(option))
      if (record.options.size === 0) {
        byAccount.delete(account)
      }
    }
  }
}
