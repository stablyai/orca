import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { readClaudeStateObjectAsync } from './claude-state-login'
import { writeSecretFileAtomically } from './claude-reauth-credentials'

const TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN'

/** False once the folder lost its token, e.g. through a manual edit. */
export async function hasClaudeSetupToken(home: string): Promise<boolean> {
  const read = await readClaudeStateObjectAsync(join(home, 'settings.json'))
  const env = read.kind === 'parsed' ? read.value?.env : null
  const token = isPlainRecord(env) ? env[TOKEN_ENV] : null
  return typeof token === 'string' && token.trim() !== ''
}

/** Claude applies its own folder's `env` over the inherited one, so no launch path carries the token. */
export async function writeClaudeSetupToken(home: string, token: string): Promise<void> {
  const file = join(home, 'settings.json')
  const linked = (await lstat(file).catch(() => null))?.isSymbolicLink()
  const read = await readClaudeStateObjectAsync(file)
  const settings = read.kind === 'absent' ? {} : read.kind === 'parsed' ? read.value : null
  // A linked settings file is shared with other accounts, which must never get this token.
  if (linked || !settings) {
    throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
  }
  const env = { ...(isPlainRecord(settings.env) ? settings.env : {}), [TOKEN_ENV]: token }
  await writeSecretFileAtomically(
    file,
    Buffer.from(`${JSON.stringify({ ...settings, env }, null, 2)}\n`, 'utf8')
  )
}
