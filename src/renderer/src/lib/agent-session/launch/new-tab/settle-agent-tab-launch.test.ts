import { describe, expect, it } from 'vitest'
import type { AgentTerminalLaunchCompletion } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import { reportedTerminalTab, settleAgentTabLaunch } from './launch-agent-in-new-tab-host-agents'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only the outcome's status and the tab id.
const created = {
  outcome: { status: 'created' },
  tabId: 'host-tab'
} as AgentTerminalLaunchCompletion

describe('settleAgentTabLaunch', () => {
  it('reports the tab a local terminal launch opened', async () => {
    await expect(
      settleAgentTabLaunch({
        surface: { kind: 'local-terminal', tabId: 'term-1' },
        pasteDraftAfterLaunch: false
      })
    ).resolves.toEqual({ kind: 'terminal', tabId: 'term-1' })
  })

  it('reports the tab a host created for a terminal launch', async () => {
    await expect(
      settleAgentTabLaunch({
        surface: { kind: 'host-published' },
        pasteDraftAfterLaunch: false,
        terminalCompletion: Promise.resolve(created)
      })
    ).resolves.toEqual({ kind: 'terminal', tabId: 'host-tab' })
  })

  it('reports the tab this client mirrored a host-created terminal under', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only the outcome's status and the tab ids.
    const mirrored = {
      outcome: { status: 'created', mirroredTabId: 'mirrored-tab' }
    } as AgentTerminalLaunchCompletion
    await expect(
      reportedTerminalTab({ opened: true, completion: Promise.resolve(mirrored) })
    ).resolves.toEqual({ tabId: 'mirrored-tab' })
  })

  it('reports no tab when the launch named none', async () => {
    await expect(reportedTerminalTab({ opened: true })).resolves.toEqual({})
  })
})
