import { afterEach, expect, it } from 'vitest'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import { usageLimitAutoContinueSwitchDeps } from './usage-limit-account-usage'

const NOW = 1_800_000_000_000

afterEach(() => installClaudeAccountPins(undefined))

it("resuming a pinned chat never lowers the host's switch floor", () => {
  const patches: unknown[] = []
  const deps = usageLimitAutoContinueSwitchDeps(
    () => ({ automaticAccountSwitching: true, automaticAccountSwitchFloors: { claude: NOW } }),
    () => null,
    (patch) => patches.push(patch)
  )
  const chat = (workspaceId: string) => ({
    provider: 'claude',
    location: { workspaceId, wslDistro: null }
  })
  installClaudeAccountPins({ bot: (ws) => (ws === 'bot-home' ? 'bot-account' : null) })
  deps.allowSwitchForCut(chat('bot-home'), NOW - 5_000)
  expect(patches).toEqual([])
  // An unpinned chat's resume reopens switching for its cut as before.
  deps.allowSwitchForCut(chat('project'), NOW - 5_000)
  expect(patches).toEqual([{ automaticAccountSwitchFloors: { claude: NOW - 5_001 } }])
})
