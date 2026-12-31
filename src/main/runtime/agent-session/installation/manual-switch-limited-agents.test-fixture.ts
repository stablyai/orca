import { vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { HOST_TEST_NOW as NOW } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { createUnsentTextPaneMover } from '../../session-lifecycle/projection/unsent-text-pane-mover'
const window = {
  usedPercent: 10,
  resetsAt: null,
  windowMinutes: 300,
  resetDescription: null
}
const healthy = { status: 'ok' as const, error: null, weekly: null, session: window }
function observations(provider: 'claude' | 'codex') {
  const readingAccount = { accountId: 'b', runtime: 'host' as const, wslDistro: null }
  const usageMetadata = { readingAccount }
  return indexAccountUsageObservations({ ...healthy, provider, updatedAt: NOW, usageMetadata }, [])
}
export function setup(auto: boolean, provider: 'codex' | 'claude' = 'codex') {
  const settings = {
    ...getDefaultSettings('/tmp'),
    automaticAccountSwitching: auto,
    activeCodexManagedAccountId: 'b',
    activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
    automaticAccountSwitchFloors: { codex: 0 }
  }
  const store = partialRuntimeStore({ getSettings: () => settings })
  const runtime = new OrcaRuntimeService(store)
  const usage = new RateLimitService()
  vi.spyOn(runtime.parts.host.accounts, 'usageRateLimits').mockReturnValue(usage)
  vi.spyOn(usage, 'cachedAccountUsage').mockReturnValue(observations(provider))
  const switched = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  const terminal = switched.adapters.get(provider)!.terminal!
  const panes: AutomaticSwitchTerminalPane[] = ['one', 'two', 'wsl', 'unknown', 'busy'].map(
    (id) => ({
      agent: 'codex',
      paneKey: id,
      pty: { ...makePty(id), isWsl: id === 'wsl' },
      session: id === 'unknown' ? null : { key: 'session_id', id }
    })
  )
  terminal.panes = async () => panes
  terminal.paneForKey = (key) => panes.find((p) => p.paneKey === key) ?? null
  terminal.paneAccount = () => 'a'
  terminal.paneStillMoves = () => true
  const sent: string[] = []
  const phaseOf = (key: string) => (key === 'busy' ? 'working' : 'done')
  vi.spyOn(runtime.parts.agents.agentTransitions, 'phaseOf').mockImplementation(phaseOf)
  vi.spyOn(runtime.parts.agents.agentTransitions, 'latestRow').mockImplementation((paneKey) =>
    makeRow({
      paneKey,
      agentType: 'codex',
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: 100,
        failure: { error: 'usage_limit_exceeded' }
      }
    })
  )
  switched.paneMover = createUnsentTextPaneMover(runtime.parts.input, () => null, {
    isSwitchingEnabled: () => auto,
    phaseOf,
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, args, current, beforeStop) => {
      if (!(await current()) || !beforeStop(makePty(ptyId))) {
        return { ok: false, reason: 'busy' }
      }
      args.assertBeforeFollowup?.()
      sent.push([ptyId, args.providerSession?.id, args.followupPrompt?.split(' ')[0]].join('/'))
      return { ok: true, ptyId: `${ptyId}-new`, followupAccepted: Promise.resolve(true) }
    }
  })
  settings.automaticAccountSwitchFloors = { codex: 200 }
  return { settings, runtime, sent, terminal, panes }
}
