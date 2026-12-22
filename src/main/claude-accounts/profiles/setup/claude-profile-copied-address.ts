import { readFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import {
  claudeSettingsExternalAuthSnapshot,
  isCustomAnthropicBaseUrl
} from '../../../claude/structured/startup/claude-external-auth'
import { isPrivateHeader, isRecord } from './claude-profile-private-settings'
import { CLAUDE_AUTH_ENV_VARS } from '../../runtime-auth/environment'

function present(value: unknown) {
  return typeof value === 'string' ? !!value.trim() : value !== undefined
}

const keys = new Set<string>([
  ...CLAUDE_AUTH_ENV_VARS,
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_CLIENT_KEY'
])
const nameOf = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name)

function hasClaudeCredential(env: Record<string, unknown>, inherited = false): boolean {
  return Object.entries(env).some(([name, value]) => {
    const key = nameOf(name)
    if (!present(value) || (inherited && key === 'CLAUDE_CODE_OAUTH_TOKEN')) {
      return false
    }
    if (key === 'ANTHROPIC_CUSTOM_HEADERS') {
      return (
        typeof value !== 'string' ||
        value
          .split(/\r?\n/)
          .some((line) => line.trim() && isPrivateHeader(line.split(':')[0].trim()))
      )
    }
    if (keys.has(key)) {
      return true
    }
    if (!key.startsWith('CLAUDE_CODE_USE_')) {
      return false
    }
    return Object.values(
      claudeSettingsExternalAuthSnapshot({ effective: { env: { [key]: String(value) } } }) ?? {}
    ).some(Boolean)
  })
}

async function read(file: string) {
  const info = await lstatIfPresent(file)
  if (info && !info.isFile()) {
    throw new Error('Expected a regular file')
  }
  const raw = info ? await readFile(file, 'utf8') : null
  const value: unknown = raw === null ? {} : parseJsonWithoutByteOrderMark(raw)
  if (!isRecord(value)) {
    throw new SyntaxError('Invalid account settings')
  }
  const { env = {} } = value
  if (!isRecord(env)) {
    throw new SyntaxError('Invalid account settings')
  }
  const key =
    Object.keys(env).find((name) => nameOf(name) === 'ANTHROPIC_BASE_URL') ?? 'ANTHROPIC_BASE_URL'
  const paired = present(value.apiKeyHelper) || hasClaudeCredential(env)
  const mode = Number(info?.mode ?? 0o600) & 0o777
  return { raw, value, env, key, address: env[key], mode, paired }
}

export async function checkCopiedAddress(home: string, env: NodeJS.ProcessEnv) {
  const file = join(home, 'settings.json')
  const marker = join(dirname(home), 'address-checked.json')
  const pending = join(dirname(home), 'address-pending.json')
  async function candidate() {
    const current = await read(file)
    if (current.paired) {
      return { current }
    }
    if (current.address !== undefined && !isCustomAnthropicBaseUrl(current.address)) {
      return { current }
    }
    const state = await read(join(home, '.claude.json')).catch((error) => {
      if (!(error instanceof SyntaxError)) {
        throw error
      }
    })
    const address = state?.paired ? undefined : (current.address ?? state?.address)
    return { current, state, address: isCustomAnthropicBaseUrl(address) ? address : undefined }
  }
  if ((await lstatIfPresent(marker)) || hasClaudeCredential(env, true)) {
    return 'done'
  }
  for (const dir of [dirname(dirname(home)), dirname(home), home]) {
    if (!(await lstatIfPresent(dir))?.isDirectory()) {
      return 'done'
    }
  }
  const mark = async () => {
    try {
      await rename(pending, marker)
    } catch (error) {
      if (!(await lstatIfPresent(marker))) {
        throw error
      }
    }
    return 'done'
  }
  let published = false
  for (let attempt = 0; attempt < 4; attempt++) {
    const { current, address, state } = await candidate()
    if (!address) {
      if (current.address === '' && (await lstatIfPresent(pending))) {
        return mark().catch(() => 'retry')
      }
      return writePluginFileAtomically(marker, '{}', {
        mode: 0o600,
        isCurrent: async () => !(await lstatIfPresent(marker))
      }).then(
        () => 'done',
        () => 'retry'
      )
    }
    const source = current.address === undefined ? '.claude.json' : 'settings.json'
    current.value.env = { ...current.env, [current.key]: '' }
    try {
      await writePluginFileAtomically(pending, JSON.stringify({ address, source }), { mode: 0o600 })
      await writePluginFileAtomically(file, `${JSON.stringify(current.value, null, 2)}\n`, {
        mode: current.mode,
        isCurrent: async () => {
          const next = await candidate().catch(() => null)
          published = !!next && next.current.raw === current.raw && next.state?.raw === state?.raw
          return published
        }
      })
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined
      return ['EROFS', 'EACCES', 'EPERM', 'ENOSPC', 'EDQUOT'].includes(String(code))
        ? 'failed'
        : 'retry'
    }
    if ((await read(file)).address === '') {
      return mark().catch(() => 'retry')
    }
    if (await lstatIfPresent(marker)) {
      return 'done'
    }
  }
  return published && (await candidate()).address ? 'failed' : 'retry'
}
