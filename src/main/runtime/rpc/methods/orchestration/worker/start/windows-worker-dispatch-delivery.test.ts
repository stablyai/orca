import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStartupPlan } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { planStartupWithPromptCandidate } from '../../../../../../../shared/agent-launch/startup/startup-line-prompt-carry'
import { tokenizeStartupCommand } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { buildWindowsDispatchBriefPointer } from '../../../../../../../shared/orchestration/workers/dispatch-brief-pointer'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { cancelWorkerStartWait } from './readiness/worker-start-waits'

const DISPATCH_ID = 'ctx_7a1e3c9b4d2f'
const EXPECTED_POINTER =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_7a1e3c9b4d2f`, then follow it.'
const EXPECTED_DEV_POINTER =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca-dev orchestration brief --dispatch ctx_7a1e3c9b4d2f`, then follow it.'

describe('Windows worker dispatch brief pointer launch and delivery', () => {
  const openDbs: OrchestrationDb[] = []
  const activeWaits: string[] = []

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (activeWaits.length > 0) {
      const dispatchId = activeWaits.pop()
      if (dispatchId) {
        cancelWorkerStartWait(dispatchId)
      }
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  it('builds the exact one-line pointer with intact backticks and quotes it safely for PowerShell and cmd.exe', () => {
    expect(buildWindowsDispatchBriefPointer(DISPATCH_ID, 'orca')).toBe(EXPECTED_POINTER)
    expect(buildWindowsDispatchBriefPointer(DISPATCH_ID, 'orca-dev')).toBe(EXPECTED_DEV_POINTER)

    for (const agent of [
      'codex',
      'claude',
      'pi',
      'antigravity',
      'opencode',
      'copilot',
      'grok'
    ] as const) {
      for (const shell of ['powershell', 'cmd'] as const) {
        const offered = planStartupWithPromptCandidate(
          {
            agent,
            cmdOverrides: {},
            platform: 'win32',
            shell,
            suppressStartupUpdatePrompt: true
          },
          EXPECTED_POINTER,
          { provesAgentInFront: true }
        )

        expect(offered.promptCarried).toBe(true)
        const plan: AgentStartupPlan | null = offered.plan
        expect(plan).not.toBeNull()
        expect(plan?.followupPrompt).toBeNull()

        // PowerShell must single-quote the prompt so backticks are never treated as escapes.
        if (shell === 'powershell') {
          expect(plan!.launchCommand).toContain(`'${EXPECTED_POINTER}'`)
          expect(plan!.launchCommand).not.toContain(`"${EXPECTED_POINTER}"`)
        } else {
          expect(plan!.launchCommand).toContain(`"${EXPECTED_POINTER}"`)
        }

        const tokenized = tokenizeStartupCommand(plan!.launchCommand, shell)
        expect(tokenized.ok).toBe(true)
        if (tokenized.ok) {
          expect(tokenized.tokens).toContain(EXPECTED_POINTER)
          const promptIndex = tokenized.tokens.indexOf(EXPECTED_POINTER)
          expect(tokenized.spans[promptIndex]?.divergesFromShell).toBe(false)
        }
      }
    }
  })
})
