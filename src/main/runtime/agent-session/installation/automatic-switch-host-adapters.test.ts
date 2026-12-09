import { expect, it, vi } from 'vitest'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticTerminalRuntime } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import {
  createHostAutomaticSwitchAdapters,
  type HostAutomaticSwitchAdapterDeps
} from './automatic-switch-host-adapters'

vi.mock('../../../providers/accounts/automatic-account-switch', () => ({
  MANAGED_ACCOUNT_LANES: { claude: 'claude', codex: 'codex' },
  switchAccountAfterLimit: async (
    _input: unknown,
    deps: { select: (id: string, beforeCommit: () => void) => Promise<unknown> }
  ) => deps.select('acct-b', () => {})
}))
vi.mock('../lifecycle/structured-session-recovery-options', () => ({
  structuredSessionRecoveryOptions: vi.fn()
}))

it('commits an automatic Claude switch without restarting an idle terminal on the spent account', async () => {
  let activeAccountId = 'acct-a'
  let selectionEpoch = 0
  const pty = { ptyId: 'pty-1', connected: true } as RuntimePtyWorktreeRecord
  const terminalRuntime = {
    ptysById: new Map([[pty.ptyId, pty]]),
    restartedClaudePanes: new Map([
      [pty.ptyId, { session: { key: 'session_id', id: 's-1' }, accountId: 'acct-a' }]
    ]),
    getClaudeSelectionEpoch: () => selectionEpoch,
    accounts: {
      getClaudeAccountsSnapshot: () => ({ activeAccountId, accounts: [] })
    },
    store: () => ({ getSettings: () => ({}) }),
    handleByPtyId: new Map(),
    paneOfPty: () => ({ paneKey: 'tab-1:leaf-1' }),
    listClaudePanes: () => [{ pty, session: { key: 'session_id', id: 's-1' } }]
  } as unknown as AutomaticTerminalRuntime
  const restartAgentPaneInPlace = vi.fn(async () => ({ ok: true as const, ptyId: 'pty-2' }))
  const deps = Object.assign(
    {
      settings: () => ({ automaticAccountSwitching: true }) as AccountSwitchSettings,
      hostAccountSelection: () => ({
        accountMutationIdle: () => true,
        selectHostAccountIfIdle: async (id: string) => {
          activeAccountId = id
          return { activeAccountId: id }
        }
      }),
      usageRateLimits: () => null,
      requireStore: () => ({ getSettings: () => ({}) }),
      onAutomaticClaudeAccountSelected: () => {
        selectionEpoch += 1
      },
      terminalRuntime
    },
    // A sweep restored behind the adapters would find this pane idle and restart it in place.
    {
      paneMove: {
        isSwitchingEnabled: () => true,
        phaseOf: () => 'rest',
        restartRefusalBeforeStop: () => null,
        restartAgentPaneInPlace
      }
    }
  ) as unknown as HostAutomaticSwitchAdapterDeps

  const claude = createHostAutomaticSwitchAdapters(deps).get('claude')!
  await claude.switch({ provider: 'claude' } as Parameters<typeof claude.switch>[0])
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(activeAccountId).toBe('acct-b')
  // The restart stops the old terminal without keeping history, deleting its scrollback.
  expect(restartAgentPaneInPlace).not.toHaveBeenCalled()
})
