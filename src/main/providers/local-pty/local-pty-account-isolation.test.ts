import { expect, it } from 'vitest'
import {
  buildInheritedLocalPtyEnvironment,
  enforceLocalPtySpawnEnvironmentOverrides
} from './local-pty-spawn-environment'

it('removes mixed-case Windows credentials before and after environment enrichment', () => {
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  try {
    const envToDelete = ['ANTHROPIC_API_KEY', 'ORCA_CLAUDE_ACCOUNT_ID']
    const env = buildInheritedLocalPtyEnvironment(
      { anthropic_api_key: 'wrong-account', Orca_Claude_Account_Id: 'wrong-pointer' },
      envToDelete
    )
    expect(env.anthropic_api_key).toBeUndefined()
    expect(env.Orca_Claude_Account_Id).toBeUndefined()
    env.Anthropic_Api_Key = 'reintroduced'
    env.orca_claude_account_id = 'reintroduced'
    enforceLocalPtySpawnEnvironmentOverrides({ cols: 80, rows: 24, envToDelete }, env)
    expect(env.Anthropic_Api_Key).toBeUndefined()
    expect(env.orca_claude_account_id).toBeUndefined()
  } finally {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  }
})
