import { defineFixture } from '../../component-fixtures/component-fixture'
import { ClaudeTerminalAccountIcon } from './ClaudeTerminalAccount'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { toRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import { emptyCodexAccountsState } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

const leafId = '11111111-1111-4111-8111-111111111111'
const tabId = 'fixture-claude-terminal'
const paneKey = makePaneKey(tabId, leafId)
const roster: ClaudeRateLimitAccountsState = {
  activeAccountId: 'work',
  accounts: ['Personal', 'Work'].map((label, index) => ({
    id: label.toLowerCase(),
    email: `${label.toLowerCase()}@example.test`,
    displayName: label,
    authMethod: 'subscription-oauth',
    createdAt: index + 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
}
let publish: ((state: ClaudeRateLimitAccountsState) => void) | undefined

export const remoteRosterChange = defineFixture({
  width: 320,
  store: {
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: { [leafId]: toRemoteRuntimePtyId('terminal-1', 'fixture-host') }
      }
    },
    agentLaunchConfigByPaneKey: {
      [paneKey]: {
        registeredAt: 1,
        identity: {},
        launchConfig: { agentArgs: '', agentEnv: { ORCA_CLAUDE_SESSION_ACCOUNT_ID: 'work' } }
      }
    }
  },
  setup: () => {
    publish = undefined
    window.api.runtimeEnvironments.subscribe = async (_request, callbacks) => {
      publish = (claude) =>
        callbacks.onResponse({
          id: 'fixture-accounts',
          ok: true,
          _meta: { runtimeId: 'fixture-runtime' },
          result: {
            type: 'snapshot',
            snapshot: { claude, codex: emptyCodexAccountsState(), rateLimits: null }
          }
        })
      publish(roster)
      return { unsubscribe: () => {}, sendBinary: () => {} }
    }
  },
  render: () => (
    <div className="flex items-center gap-2 p-4">
      <ClaudeTerminalAccountIcon paneKey={paneKey} />
      <span>Remote Claude terminal</span>
    </div>
  ),
  interact: async (frame) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (frame.querySelector('[role="img"][aria-label="Work"]')?.textContent !== '2') {
      throw new Error('The initial remote account identity did not load')
    }
    const work = roster.accounts[1]!
    publish?.({ ...roster, accounts: [{ ...work, displayName: 'Reviews', updatedAt: 2 }] })
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (frame.querySelector('[role="img"][aria-label="Reviews"]')?.textContent !== '1') {
      throw new Error('The mounted remote account marker did not follow the roster change')
    }
  }
})
