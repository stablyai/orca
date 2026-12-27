// COMPAT(session-tabs-clients): v1.4.280 clients' tab gestures, as recorded, through the code main runs for them; remove with session.tabs.
import { describe, expect, it } from 'vitest'
import samples from '../../../../shared/workspace-layout/wire-samples/old-client-requests/v1.4.280.json'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeMobileSessionClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { CloseTab } from '../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { TerminalCreateParams } from '../../../../shared/rpc-contract/terminal/terminal-unary-params'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { projectSessionTabs } from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { BLANK_BROWSER_TAB_STATE } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import {
  admitPaneToSession,
  type TerminalPaneAdmission
} from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { spawnInAdmittedPane } from '../../terminal/launch/runtime-pane-admission'
import { allocateTerminalPaneIdentity } from '../../terminal/identity/runtime-terminal-pane-identity'
import { closeInMainLayout } from './main-layout-close-command'

type Sample = keyof typeof samples
const leaf = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`

/** One group: a pinned split terminal, a pinned terminal, a Git graph, a page, a terminal, a page another desktop hosts, a chat. */
function session(): WorkspaceLayoutModel {
  const ctx = testContext()
  const tabs = build(ctx, [
    { type: 'createTerminalTab', workspace: WS, tabId: 'tab-api', leafId: leaf('a1') },
    { type: 'createTerminalTab', workspace: WS, tabId: 'tab-pinned', leafId: leaf('a2') },
    {
      type: 'openEditorTab',
      workspace: WS,
      tabId: 'tab-graph',
      fileId: `${WS}::git-graph`,
      contentType: 'git-graph'
    },
    { type: 'openBrowserTab', workspace: WS, tabId: 'tab-docs', browserTabId: 'browser-docs' },
    { type: 'createTerminalTab', workspace: WS, tabId: 'tab-shell', leafId: leaf('a4') },
    { type: 'openBrowserTab', workspace: WS, tabId: 'tab-shared', browserTabId: 'browser-shared' },
    {
      type: 'openAgentSessionTab',
      workspace: WS,
      tabId: 'tab-chat',
      sessionId: 'session-1',
      agent: 'codex'
    }
  ]).model
  return build(
    ctx,
    [
      {
        type: 'splitPane',
        workspace: WS,
        tabId: 'tab-api',
        leafId: leaf('a1'),
        direction: 'vertical',
        newLeafId: leaf('a3')
      },
      { type: 'setTabProps', workspace: WS, tabId: 'tab-api', isPinned: true },
      { type: 'setTabProps', workspace: WS, tabId: 'tab-pinned', isPinned: true }
    ],
    tabs
  ).model
}

/** The rows the runtime holds: main's projection, the shared page placed on another desktop, and
 *  optionally a page row main's layout does not hold yet. */
function heldRows(model: WorkspaceLayoutModel, unheld: boolean): RuntimeMobileSessionTabsResult {
  const page = { ...BLANK_BROWSER_TAB_STATE, url: 'https://example.com' }
  const rows = projectSessionTabs(
    WS,
    model.workspaces[WS]!,
    { groups: {}, panes: {}, editorDrafts: {} },
    {
      tabLabels: {},
      terminalRows: {},
      browserTabs: { [WS]: { 'browser-docs': page, 'browser-shared': page } }
    },
    false
  )
  const tabs = rows.tabs.map((row): RuntimeMobileSessionClientTab =>
    row.type === 'terminal'
      ? { ...row, status: 'pending-handle', terminal: null }
      : row.id === 'tab-shared' && row.type === 'browser'
        ? {
            ...row,
            placement: {
              kind: 'client' as const,
              browserHostClientId: 'desktop-2',
              browserHostGeneration: 1,
              pageHostGeneration: 1
            }
          }
        : row
  )
  const group = rows.tabGroups![0]!
  const early = { ...tabs.find((row) => row.id === 'tab-docs')!, id: 'tab-early' }
  const tabOrder = [...group.tabOrder]
  if (unheld) {
    tabOrder.splice(tabOrder.indexOf('tab-shared') + 1, 0, 'tab-early')
  }
  return {
    ...rows,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    tabs: unheld ? [...tabs, early] : tabs,
    tabGroups: [{ ...group, tabOrder }]
  }
}

/** session.tabs.close as main runs it for a terminal row: the row, then main's pane or tab close. */
async function close(model: WorkspaceLayoutModel, name: Sample) {
  const { tabId } = CloseTab.parse(samples[name].params)
  const rows = heldRows(model, false).tabs
  const row =
    rows.find((candidate) => candidate.id === tabId) ??
    rows.find((candidate) => candidate.type === 'terminal' && candidate.parentTabId === tabId)
  if (row?.type !== 'terminal') {
    throw new Error(`${name} names no terminal row`)
  }
  let next = model
  try {
    const result = await closeInMainLayout(
      {
        panesOfTab: (id) => {
          const tab = next.workspaces[WS]!.tabs.find((entry) => entry.id === id)
          const leafIds =
            tab?.kind === 'terminal' ? collectLayoutLeafIdsInOrder(tab.panes.root) : []
          return leafIds.map((leafId) => ({ leafId, ptyId: null }))
        },
        applyLayoutCommand: async (command) => {
          if (command.type !== 'closeTabs' && command.type !== 'closePane') {
            throw new Error(`a close sent ${command.type}`)
          }
          const applied = applyLayoutCommand(next, command, testContext())
          next = applied.ok ? applied.model : next
          return applied
        },
        stop: async () => ({ stopped: false }),
        whileClosing: (_ptyIds, close) => close(),
        remoteSessionIdOf: () => undefined
      },
      {
        worktreeId: WS,
        tabId: row.parentTabId,
        leafId: row.leafId,
        wholeTab: row.id !== tabId,
        stopEnded: false,
        recordClose: 'user'
      }
    )
    return { closesTab: result?.closesTab, model: next }
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error), model: next }
  }
}

/** terminal.create as main starts it: the sent ids when valid, then the pane admission before the spawn. */
async function create(model: WorkspaceLayoutModel, name: Sample) {
  const params = TerminalCreateParams.parse(samples[name].params)
  const { tabId, leafId } = allocateTerminalPaneIdentity(params)
  let session = saveWorkspaceLayout(asLoaded(model))
  let written = false
  const store = {
    parts: {
      ptyBindings: {
        admitTerminalPane: async (admission: TerminalPaneAdmission) => {
          const change = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, admission)
          written = change.session !== null
          session = change.session ?? session
          return change.value
        },
        withdrawTerminalPane: async () => null
      }
    }
  }
  let reply: string
  try {
    await spawnInAdmittedPane(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create reads only the store's pane admission and withdrawal.
      store as unknown as RuntimeStore,
      { spawn: async () => ({ id: 'pty-1' }) },
      { worktreeId: WS, tabId, leafId, cols: 80, rows: 24 }
    )
    reply = 'started'
  } catch (error) {
    reply = error instanceof Error ? error.message : String(error)
  }
  const after = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  ).layout.workspaces[WS]!
  const tab = after.tabs.find((entry) => entry.id === tabId)
  return {
    reply,
    written,
    panes: tab?.kind === 'terminal' ? tab.panes.root : undefined,
    after
  }
}

describe('v1.4.280 terminal row closes', () => {
  it.each(['close-a-pinned-split-tab', 'close-the-only-pane-of-a-pinned-tab'] as const)(
    'refuse %s with terminal_tab_pinned and change nothing',
    async (name) => {
      const before = session()
      const { refused, model } = await close(before, name)
      expect(refused).toBe('terminal_tab_pinned')
      expect(model.workspaces[WS]).toEqual(before.workspaces[WS])
    }
  )
})

describe('v1.4.280 terminal creates naming their own tab and pane ids', () => {
  it.each([
    // No v1.4.280 create adds a pane to a held tab (splits use terminal.split): it is a late restore or reopen.
    ['create-a-pane-the-held-tab-lacks', 'terminal_pane_closed'],
    ['create-a-pane-another-tab-holds', 'terminal_pane_closed']
  ] as const)('refuse %s with %s and write nothing', async (name, code) => {
    const before = session()
    const created = await create(before, name)
    expect(created).toMatchObject({ reply: code, written: false })
    expect(created.after.tabs).toEqual(
      loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        saveWorkspaceLayout(asLoaded(before)),
        nameBasedLoadContext()
      ).layout.workspaces[WS]!.tabs
    )
  })

  it('never bring back a pane the user closed while its create was in flight', async () => {
    const ctx = testContext()
    const closed = build(
      ctx,
      [{ type: 'closePane', workspace: WS, tabId: 'tab-api', leafId: leaf('a1') }],
      session()
    ).model
    const created = await create(closed, 'create-a-pane-closed-in-flight')
    expect(created).toMatchObject({
      reply: 'terminal_pane_closed',
      written: false,
      panes: { type: 'leaf', leafId: leaf('a3') }
    })
  })
})
