import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  hasClaudeNonSubscriptionSettingsEnv,
  initialSwitchStop
} from '../../../providers/accounts/account-recovery-history'

// Claude Code 2.1.346 binary names all six CLAUDE_CODE_USE_* switches as providers that are not firstParty.
const PROVIDER_SWITCHES = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'
]

const dirs: string[] = []
afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function configDirWithEnv(env: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-non-subscription-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env }))
  return dir
}

describe('Claude third-party provider switches count as non-subscription auth', () => {
  it.each(PROVIDER_SWITCHES)('stops automatic account switching for %s', (name) => {
    const stop = initialSwitchStop('claude', { [name]: '1' }, false)
    expect(stop).toBe('external_login')
  })

  it.each(PROVIDER_SWITCHES)(
    'reads %s from Claude settings env as non-subscription',
    async (name) => {
      await expect(
        hasClaudeNonSubscriptionSettingsEnv(configDirWithEnv({ [name]: 'true' }))
      ).resolves.toBe(true)
    }
  )
})
