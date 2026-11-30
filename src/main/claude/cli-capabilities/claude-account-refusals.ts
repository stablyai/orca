import { resolve, posix } from 'node:path'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import type { ClaudeCliLaunch } from './claude-cli-flag-support'

const MAX_ACCOUNTS = 256

export type ClaudeAccountLaunch = Pick<
  ClaudeCliLaunch,
  'env' | 'hostKey' | 'accountConfigDir' | 'cwd'
>

export function claudeAccountKey(launch: ClaudeAccountLaunch): string {
  const folder = (launch.accountConfigDir || defaultClaudeConfigDir(launch.env)).trim()
  const path = launch.hostKey ? posix.resolve(launch.cwd, folder) : resolve(launch.cwd, folder)
  const normalized = !launch.hostKey && process.platform === 'win32' ? path.toLowerCase() : path
  return JSON.stringify([launch.hostKey ?? 'local', normalized.replace(/[\\/]+$/, '')])
}

/** Managed-settings refusals per host and config folder; each one is trusted for `ttlMs`. */
export function createClaudeAccountRefusals(deps: { now: () => number; ttlMs: number }) {
  const byAccount = new Map<string, Map<string, number>>()
  return {
    /** True only while the refusal is fresh, so a lifted policy gets retried after `ttlMs`. */
    refused: (launch: ClaudeAccountLaunch, option: string): boolean => {
      const expiresAt = byAccount.get(claudeAccountKey(launch))?.get(option)
      return expiresAt !== undefined && deps.now() < expiresAt
    },
    /** Also true after expiry: an unproven lift must not make a terminal launch fail again. */
    everRefused: (launch: ClaudeAccountLaunch, options: readonly string[]): boolean => {
      const refused = byAccount.get(claudeAccountKey(launch))
      return options.some((option) => refused?.has(option) === true)
    },
    remember: (launch: ClaudeAccountLaunch, options: readonly string[]): void => {
      const account = claudeAccountKey(launch)
      const refused = byAccount.get(account) ?? new Map<string, number>()
      byAccount.delete(account)
      byAccount.set(account, refused)
      for (const stale of byAccount.keys()) {
        if (byAccount.size <= MAX_ACCOUNTS) {
          break
        }
        byAccount.delete(stale)
      }
      const expiresAt = deps.now() + deps.ttlMs
      options.forEach((option) => refused.set(option, expiresAt))
    },
    forget: (launch: ClaudeAccountLaunch, options: readonly string[]): void => {
      const refused = byAccount.get(claudeAccountKey(launch))
      options.forEach((option) => refused?.delete(option))
    }
  }
}
