import { afterEach, expect, it } from 'vitest'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { resolvePublishedUsageLimitState } from './structured-agent-session-usage-limit-disposition'

const NOW = 1_800_000_000_000
const RESET = NOW + 60 * 60_000
const OTHER_ACCOUNT_RESET = NOW + 10 * 60_000

afterEach(() => installClaudeAccountPins(undefined))

function published(record: ReturnType<typeof agentSessionRecordFixture>) {
  return resolvePublishedUsageLimitState({
    cut: { turnItemId: 't-1', chain: 0, resetsAt: RESET, turnEndedAt: NOW - 1 },
    hold: {
      resetsAt: RESET,
      unknownReset: false,
      awaitingRoom: false,
      awaitingReading: false,
      releasedByRoom: false
    },
    cancel: undefined,
    attempt: undefined,
    isEligible: () => true,
    record,
    auto: {
      isEnabled: () => true,
      subscribe: () => () => {},
      isWorkspaceAsleep: () => false,
      earliestSwitchResetAt: () => OTHER_ACCOUNT_RESET
    },
    now: NOW
  })
}

it("shows a pinned chat its own reset, not another account's earlier one", () => {
  const record = agentSessionRecordFixture({ sessionId: 'chat-1', provider: 'claude' })
  // Unpinned, the chat can switch, so it shows the earlier reset of another account.
  expect(published(record)?.switchResetAt).toBe(OTHER_ACCOUNT_RESET)

  installClaudeAccountPins({
    bot: (ws) => (ws === record.location.workspaceId ? 'bot-account' : null)
  })
  const pinned = published(record)
  expect(pinned?.state).toBe('scheduled')
  expect(pinned?.switchResetAt).toBeUndefined()
  expect(pinned?.resetsAt).toBe(RESET)
})
