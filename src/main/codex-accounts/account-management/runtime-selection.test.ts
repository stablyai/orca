import { describe, expect, it } from 'vitest'
import { selectedCodexHomeForOtherAgents } from './runtime-selection'

const prepare = async ({ launchEnv }: { launchEnv: NodeJS.ProcessEnv }) =>
  `/orca/codex-accounts/acct/home for ${launchEnv.CHAT ?? 'none'}`

describe('selectedCodexHomeForOtherAgents', () => {
  it('prepares the selected managed account home with the chat environment', async () => {
    const home = await selectedCodexHomeForOtherAgents(prepare, () => ({
      activeCodexManagedAccountId: 'acct'
    }))({ CHAT: 'claude' })

    expect(home).toBe('/orca/codex-accounts/acct/home for claude')
  })

  it('leaves the system ~/.codex untouched when no managed account is selected', async () => {
    const home = await selectedCodexHomeForOtherAgents(
      async () => {
        throw new Error('launch prep must not run without a managed account')
      },
      () => ({})
    )({})

    expect(home).toBeNull()
  })

  it('is null on a host without Codex launch preparation', async () => {
    const home = await selectedCodexHomeForOtherAgents(null, () => ({
      activeCodexManagedAccountId: 'acct'
    }))({})

    expect(home).toBeNull()
  })
})
