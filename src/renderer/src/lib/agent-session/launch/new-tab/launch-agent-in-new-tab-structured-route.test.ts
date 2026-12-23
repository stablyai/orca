import { expect, it, vi } from 'vitest'
import { adoptAgentSessionLaunchVerdict } from '../routing/agent-session-launch-plan'
import {
  admitStructuredLaunchOnHost,
  type StructuredLaunchAdmission
} from '../structured-agent-session-host-admission'
import { nonRefusedAgentLaunch } from './agent-tab-launch-outcome.test-fixture'
import { launchStructuredAgentFromNewTab } from './launch-agent-in-new-tab-structured-route'

vi.mock('../structured-agent-session-host-admission', () => ({
  admitStructuredLaunchOnHost: vi.fn()
}))

it.each(['admitted', 'declined'] as const)(
  'cancels the handoff if its destination disappears before the %s verdict',
  async (kind) => {
    const answer = Promise.withResolvers<StructuredLaunchAdmission>()
    vi.mocked(admitStructuredLaunchOnHost).mockReturnValueOnce(answer.promise)
    const worktreeId = 'repo::/work/project'
    let available = true
    const plan = adoptAgentSessionLaunchVerdict({
      requestId: 'handoff',
      agent: 'codex',
      route: 'structured-native-chat',
      executionHostId: 'local',
      worktreeId,
      prompt: 'Continue the review.'
    })
    const launch = nonRefusedAgentLaunch(
      launchStructuredAgentFromNewTab({
        plan,
        worktreeId,
        canOpenAfterAdmission: () => available,
        openTerminal: () => ({
          surface: { kind: 'local-terminal', tabId: 'fallback' },
          pasteDraftAfterLaunch: false
        })
      })
    )

    available = false
    answer.resolve({ kind })
    await expect(launch?.structuredSettlement).resolves.toEqual({
      kind: 'cancelled',
      sessionId: null
    })
    await expect(launch?.promptDeliveryResult).resolves.toMatchObject({ delivered: false })
  }
)
