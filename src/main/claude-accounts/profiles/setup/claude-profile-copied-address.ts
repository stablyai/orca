import { lstat, readFile, rename } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import { dirname, join } from 'node:path'
import { lock } from '../../../../shared/filesystem/file-lock'
import { runSerializedForClaudeConfig } from '../../../claude/configuration/claude-global-config-lock'
import {
  claudeSettingsExternalAuthSnapshot,
  isCustomAnthropicBaseUrl
} from '../../../claude/structured/startup/claude-external-auth'

export function serializeProfileSettings<T>(file: string, edit: () => Promise<T>): Promise<T> {
  return runSerializedForClaudeConfig(file, async () => {
    // Setup workers, the guest helper and orcad have separate in-memory queues.
    const release = await lock(file, {
      realpath: false,
      retries: { retries: 12, minTimeout: 20, maxTimeout: 200 }
    })
    try {
      return await edit()
    } finally {
      await release().catch(() => {})
    }
  })
}

function nonempty(value: unknown): boolean {
  return typeof value === 'string' && !!value.trim()
}

export function hasClaudeCredential(env: Record<string, unknown>): boolean {
  const flags = claudeSettingsExternalAuthSnapshot({ effective: { env } })
  return (
    Object.entries(flags ?? {}).some(([name, enabled]) => name !== 'customBaseUrl' && enabled) ||
    [
      'AWS_BEARER_TOKEN_BEDROCK',
      'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
      'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
      'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
      'CLAUDE_CODE_CLIENT_KEY'
    ].some((key) => nonempty(env[key]))
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function read(file: string) {
  const stat = await lstat(file).catch((error) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  })
  if (stat && !stat.isFile()) {
    throw new Error('Not a regular file')
  }
  const value: unknown = stat ? parseJsonWithoutByteOrderMark(await readFile(file, 'utf8')) : {}
  if (!isRecord(value)) {
    throw new Error('Invalid account settings')
  }
  const { env = {} } = value
  if (!isRecord(env) || Object.values(env).some((item) => typeof item !== 'string')) {
    throw new Error('Invalid account environment')
  }
  return { value, env, stat }
}

// Only dispatch a worker for a candidate. Setup still marks ordinary accounts in the background.
export async function needsAddressRepair(home: string): Promise<boolean> {
  if (await lstat(join(dirname(home), 'address-checked.json')).catch(() => null)) {
    return false
  }
  const current = await read(join(home, 'settings.json'))
  const state = await read(join(home, '.claude.json'))
  const saved = await read(join(dirname(home), 'address-pending.json'))
  const address = current.env.ANTHROPIC_BASE_URL ?? state.env.ANTHROPIC_BASE_URL
  return isCustomAnthropicBaseUrl(address) && (!saved.stat || saved.value.address === address)
}

export async function checkCopiedAddress(home: string, shellCredential: boolean): Promise<boolean> {
  const file = join(home, 'settings.json')
  const marker = join(dirname(home), 'address-checked.json')
  const pending = join(dirname(home), 'address-pending.json')
  if (shellCredential || (await lstat(marker).catch(() => null))) {
    return true
  }
  return serializeProfileSettings(file, async () => {
    if ((await read(marker)).stat) {
      return true
    }
    const current = await read(file)
    const own = current.env.ANTHROPIC_BASE_URL
    const state = await read(join(home, '.claude.json'))
    const saved = await read(pending)
    const address = own ?? state.env.ANTHROPIC_BASE_URL
    const source = own === undefined ? '.claude.json' : 'settings.json'
    const paired = [current, state].some(
      (entry) => hasClaudeCredential(entry.env) || nonempty(entry.value.apiKeyHelper)
    )
    if (!isCustomAnthropicBaseUrl(address) || paired) {
      if (!saved.stat) {
        await writePluginFileAtomically(marker, '{}', { mode: 0o600 })
      } else if (own === '') {
        await rename(pending, marker)
      }
      return true
    }
    if (saved.stat && saved.value.address !== address) {
      return true
    }
    try {
      if (!saved.stat) {
        await writePluginFileAtomically(pending, JSON.stringify({ address, source }), {
          mode: 0o600
        })
      }
      current.value.env = { ...current.env, ANTHROPIC_BASE_URL: '' }
      const mode = (current.stat?.mode ?? 0o600) & 0o777
      await writePluginFileAtomically(file, `${JSON.stringify(current.value, null, 2)}\n`, { mode })
    } catch {
      return false
    }
    if ((await read(file)).env.ANTHROPIC_BASE_URL === '') {
      await rename(pending, marker)
    }
    return true
  }).catch(() => true)
}

export async function warnIfRestored(home: string, env: unknown) {
  const address = isRecord(env) ? env.ANTHROPIC_BASE_URL : undefined
  if (nonempty(address)) {
    const checked = await read(join(dirname(home), 'address-checked.json')).catch(() => null)
    if (checked?.value.address === address) {
      console.warn('[claude-profile] Keeping a restored custom API address')
    }
  }
}
