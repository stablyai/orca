import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { postHookEvent } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { recordCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import {
  LEAF_A,
  PTY_A,
  setupMainOwnedWorkspace,
  TAB_ID,
  WORKTREE_ID
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'
import {
  recordTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../../terminal/identity/terminal-pane-account-registry'

let root: string
vi.mock('../../../codex/configuration/homes/codex-home-paths', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOrcaUserDataPath: () => root
}))

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-pane-new-conversation-'))
  await agentHookServer.start({ env: 'production', userDataPath: root })
  await warmTerminalPaneAccounts()
})

afterEach(() => {
  vi.restoreAllMocks()
  agentHookServer.stop()
  resetTerminalPaneAccountRegistryForTests()
  rmSync(root, { recursive: true, force: true })
})

async function movedPane(agent: 'claude' | 'codex') {
  const { runtime } = await setupMainOwnedWorkspace()
  const settings = {
    ...getDefaultSettings(root),
    claudeManagedAccounts: ['a', 'b'].map((id) => ({
      id,
      email: `${id}@example.test`,
      managedAuthPath: join(root, id),
      authMethod: 'unknown' as const,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
  }
  vi.spyOn(runtime.requireStore(), 'getSettings').mockReturnValue(settings)
  vi.spyOn(runtime['accounts'], 'getClaudeAccountsSnapshot').mockReturnValue({
    accounts: [],
    activeAccountId: null
  })
  Object.assign(runtime, {
    getAgentProviderSessionRowsForPaneFn: (key: string) =>
      agentHookServer.getStatusRowsForPaneOrHandle(key)
  })
  const paneKey = makePaneKey(TAB_ID, LEAF_A)
  const setIncarnation = (incarnationId: string) =>
    Object.assign(runtime['ptysById'].get(PTY_A)!, { incarnationId })
  setIncarnation('moved')
  recordCodexPaneAccount(PTY_A, { selectionKey: 'host', accountId: 'b' })
  recordTerminalPaneAccount(PTY_A, {
    provider: agent,
    paneKey,
    incarnationId: 'moved',
    accountId: 'b',
    sessionId: 'first'
  })
  const terminal = runtime.getAutomaticSwitchRuntime().adapters.get(agent)!.terminal!
  return {
    setIncarnation,
    account: () => terminal.paneAccount(terminal.paneForKey!(paneKey)!),
    session: () => terminal.paneForKey!(paneKey)?.session?.id,
    hook: (event: string, session: string, folder: string, source?: string) =>
      postHookEvent(
        agentHookServer,
        {
          paneKey,
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          env: 'production',
          payload: {
            hook_event_name: event,
            session_id: session,
            transcript_path: join(root, folder, 'projects', 'x', `${session}.jsonl`),
            ...(source ? { source } : { prompt: 'again' })
          }
        },
        `/hook/${agent}`
      )
  }
}

it('reads the account of a moved Claude pane from the conversation /clear started', async () => {
  const pane = await movedPane('claude')
  await pane.hook('SessionStart', 'first', 'b', 'resume')
  expect([pane.session(), pane.account()]).toEqual(['first', 'b'])
  await pane.hook('SessionStart', 'second', 'b', 'clear')
  await pane.hook('UserPromptSubmit', 'second', 'b')
  expect([pane.session(), pane.account()]).toEqual(['second', 'b'])
  // A `claude` started by hand in the same shell can use another account's folder.
  await pane.hook('SessionStart', 'third', 'a', 'startup')
  expect([pane.session(), pane.account()]).toEqual(['third', 'a'])
  pane.setIncarnation('reused')
  expect(pane.account()).toBeUndefined()
})

it('keeps the launch account of a resumed Codex pane after /new', async () => {
  const pane = await movedPane('codex')
  await pane.hook('UserPromptSubmit', 'first', 'b')
  expect([pane.session(), pane.account()]).toEqual(['first', 'b'])
  await pane.hook('SessionStart', 'second', 'b', 'startup')
  await pane.hook('UserPromptSubmit', 'second', 'b')
  expect([pane.session(), pane.account()]).toEqual(['second', 'b'])
  pane.setIncarnation('reused')
  expect(pane.account()).toBeUndefined()
})
