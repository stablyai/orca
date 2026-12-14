import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'

const WORKSPACE = 'folder:ws'
const TAB_A = 'tab-a'
const TAB_C = 'tab-c'
const TAB_OWN = 'tab-own'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_C = '22222222-2222-4222-8222-222222222222'
const LEAF_OWN = '33333333-3333-4333-8333-333333333333'
const PTY_A = 'pty-a'
const PTY_C = 'pty-c'
const PTY_OWN = 'pty-own'

const HOST_STATE: ClaudeHostFolders = {
  accounts: [
    {
      id: 'acct-a',
      displayName: 'Account A',
      email: 'acct-a@example.test',
      home: '/fake/claude-accounts/acct-a',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-b',
      displayName: 'Account B',
      email: 'acct-b@example.test',
      home: '/fake/claude-accounts/acct-b',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-c',
      displayName: 'Account C',
      email: 'acct-c@example.test',
      home: '/fake/claude-accounts/acct-c',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ],
  systemDefaultHome: '/fake/home/.claude'
}

let folder = ''
const createdRuntimes: OrcaRuntimeService[] = []

afterEach(() => {
  for (const runtime of createdRuntimes.splice(0)) {
    runtime.onPtyExit(PTY_A, 0)
    runtime.onPtyExit(PTY_C, 0)
    runtime.onPtyExit(PTY_OWN, 0)
  }
  vi.restoreAllMocks()
  if (folder) {
    rmSync(folder, { recursive: true, force: true })
    folder = ''
  }
})

it('includes unheld Claude panes on an older account when switching B -> C while skipping target and own-folder panes', async () => {
  folder = mkdtempSync(join(tmpdir(), 'orca-claude-switch-'))
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: [
        {
          id: TAB_A,
          ptyId: PTY_A,
          worktreeId: WORKSPACE,
          title: 'claude-a',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        },
        {
          id: TAB_C,
          ptyId: PTY_C,
          worktreeId: WORKSPACE,
          title: 'claude-c',
          customTitle: null,
          color: null,
          sortOrder: 1,
          createdAt: 2
        },
        {
          id: TAB_OWN,
          ptyId: PTY_OWN,
          worktreeId: WORKSPACE,
          title: 'claude-own',
          customTitle: null,
          color: null,
          sortOrder: 2,
          createdAt: 3
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_A]: {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: PTY_A }
      },
      [TAB_C]: {
        root: { type: 'leaf', leafId: LEAF_C },
        activeLeafId: LEAF_C,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_C]: PTY_C }
      },
      [TAB_OWN]: {
        root: { type: 'leaf', leafId: LEAF_OWN },
        activeLeafId: LEAF_OWN,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_OWN]: PTY_OWN }
      }
    },
    sleepingAgentSessionsByPaneKey: {
      [`${TAB_A}:${LEAF_A}`]: {
        paneKey: `${TAB_A}:${LEAF_A}`,
        tabId: TAB_A,
        worktreeId: WORKSPACE,
        agent: 'claude',
        providerSession: {
          key: 'session_id',
          id: 'sess-a',
          transcriptPath: '/fake/claude-accounts/acct-a/projects/demo/sess-a.jsonl'
        },
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1
      },
      [`${TAB_C}:${LEAF_C}`]: {
        paneKey: `${TAB_C}:${LEAF_C}`,
        tabId: TAB_C,
        worktreeId: WORKSPACE,
        agent: 'claude',
        providerSession: {
          key: 'session_id',
          id: 'sess-c',
          transcriptPath: '/fake/claude-accounts/acct-c/projects/demo/sess-c.jsonl'
        },
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1
      },
      [`${TAB_OWN}:${LEAF_OWN}`]: {
        paneKey: `${TAB_OWN}:${LEAF_OWN}`,
        tabId: TAB_OWN,
        worktreeId: WORKSPACE,
        agent: 'claude',
        providerSession: {
          key: 'session_id',
          id: 'sess-own',
          transcriptPath: '/opt/custom-claude-home/projects/demo/sess-own.jsonl'
        },
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  }

  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only managed accounts and policy.
      getSettings: () => ({ claudeAccountSwitchRunningSessions: 'ask' }) as GlobalSettings
    })
  )
  const runtime = new OrcaRuntimeService(store)
  createdRuntimes.push(runtime)
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true,
    getForegroundProcess: async () => 'claude'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: accounts snapshot is read only for the Ask staleness check.
  ;(runtime as unknown as { accounts: { getClaudeAccountsSnapshot: () => unknown } }).accounts = {
    getClaudeAccountsSnapshot: () => ({ ...HOST_STATE, activeAccountId: 'acct-c' })
  }

  registerBoundPty(runtime, PTY_A, WORKSPACE, null, { tabId: TAB_A, leafId: LEAF_A })
  registerBoundPty(runtime, PTY_C, WORKSPACE, null, { tabId: TAB_C, leafId: LEAF_C })
  registerBoundPty(runtime, PTY_OWN, WORKSPACE, null, { tabId: TAB_OWN, leafId: LEAF_OWN })

  const summary = await runtime.moveRunningClaudePanes({
    target: { runtime: 'host' },
    before: { state: HOST_STATE, accountId: 'acct-b' },
    after: { state: HOST_STATE, accountId: 'acct-c' },
    runningSessions: 'ask'
  })

  // Under Ask, only the older-account pane A is offered for restart; target pane C and own-folder pane are skipped.
  expect(summary).toEqual({
    restarting: 0,
    notMoved: 1,
    canRestart: 1,
    askId: '1'
  })
})
