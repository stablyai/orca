// COMPAT(layout-owner): v1.4.280 clients' tab gestures, as recorded, through the code main runs for them; remove with session.tabs.
import { describe, expect, it, vi } from 'vitest'
import samples from '../../../../shared/workspace-layout/wire-samples/old-client-requests/v1.4.280.json'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeMobileSessionClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  CloseTab,
  MoveTab
} from '../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { TerminalCreateParams } from '../../../../shared/rpc-contract/terminal/terminal-unary-params'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { translateSessionTabMove } from '../../../../shared/workspace-layout/old-client/old-client-method-translation'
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
import { heldTabAdmission } from '../../../persistence/terminal-topology/pane-admission/held-tab-pane-admission'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { spawnInAdmittedPane } from '../../terminal/launch/runtime-pane-admission'
import { projectSessionTabsForClient } from '../../rpc/methods/session-tabs/session-tabs-client-projection'
import { translateProjectedSessionTabMove } from '../../rpc/methods/session-tabs/session-tab-browser-placement-projection'
import { allocateTerminalPaneIdentity } from '../../terminal/identity/runtime-terminal-pane-identity'
import { closeInMainLayout } from './main-layout-close-command'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

type Sample = keyof typeof samples
const leaf = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`
type Client = { kind: 'mobile' | 'runtime'; capabilities: RuntimeCapability[] }
/** v1.4.280's desktop draws chats and other desktops' pages; no client is shown a Git graph tab. */
const DESKTOP: Client = {
  kind: 'runtime',
  capabilities: [
    BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
  ]
}
/** A client without browser.clientHost.v1 is not shown pages another desktop hosts. */
const NO_CLIENT_PAGES: Client = {
  kind: 'runtime',
  capabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}
/** Nor, without agent-session.structured.v1, chats. */
const NO_CHATS: Client = { kind: 'runtime', capabilities: [] }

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

const order = (model: WorkspaceLayoutModel) => model.workspaces[WS]!.groups[0]!.tabOrder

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

/** session.tabs.move as main runs it: the client's projection, then main's translation and commands. */
function move(
  model: WorkspaceLayoutModel,
  name: Sample,
  client: Client,
  unheld = false
): { order: string[] } | { refused: string } {
  const raw = heldRows(model, unheld)
  const hosts = { describeClientHostedBrowserPage: () => undefined }
  try {
    const projected = projectSessionTabsForClient(raw, client.kind, client.capabilities, hosts)
    const params = translateProjectedSessionTabMove(
      raw,
      projected,
      MoveTab.parse(samples[name].params)
    )
    const translation = translateSessionTabMove(WS, model.workspaces[WS]!, raw, params)
    if (!translation.ok) {
      return { refused: translation.code }
    }
    let next = model
    for (const command of translation.commands) {
      const applied = applyLayoutCommand(next, command, testContext())
      if (!applied.ok) {
        return { refused: applied.code }
      }
      next = applied.model
    }
    return { order: order(next) }
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) }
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
    admitTerminalPane: async (admission: TerminalPaneAdmission) => {
      const change = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, admission)
      written = change.session !== null
      session = change.session ?? session
      return change.value
    },
    withdrawTerminalPane: async () => null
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

const BEFORE = [
  'tab-api',
  'tab-pinned',
  'tab-graph',
  'tab-docs',
  'tab-shell',
  'tab-shared',
  'tab-chat'
]

describe('v1.4.280 reorders from a client that sees only some tabs', () => {
  it('keep the slots of tabs the client cannot see (a Git graph, a page another desktop hosts)', () => {
    const model = session()
    expect(model.workspaces[WS]!.groups[0]!.id).toBe(
      samples['reorder-past-hidden-tabs'].params.targetGroupId
    )
    expect(order(model)).toEqual(BEFORE)
    expect(move(model, 'reorder-past-a-git-graph-tab', DESKTOP)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-shell',
        'tab-docs',
        'tab-shared',
        'tab-chat'
      ]
    })
    expect(move(model, 'reorder-past-hidden-tabs', NO_CLIENT_PAGES)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-shell',
        'tab-docs',
        'tab-shared',
        'tab-chat'
      ]
    })
    expect(move(model, 'reorder-chat-to-front-past-hidden-tabs', NO_CLIENT_PAGES)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-chat',
        'tab-docs',
        'tab-shared',
        'tab-shell'
      ]
    })
    expect(move(model, 'reorder-from-a-client-without-chats', NO_CHATS)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-shell',
        'tab-docs',
        'tab-shared',
        'tab-chat'
      ]
    })
  })

  it.each([
    ['reorder-naming-a-hidden-tab', 'invalid_tab_order'],
    ['reorder-missing-a-shown-tab', 'invalid_tab_order'],
    ['reorder-repeating-a-tab', 'invalid_tab_order'],
    ['move-a-hidden-tab', 'tab_not_found']
  ] as const)('refuse %s with %s', (name, code) => {
    expect(move(session(), name, NO_CLIENT_PAGES)).toEqual({ refused: code })
  })
})

describe('v1.4.280 drops beside a row main does not hold yet', () => {
  it('land before the next row main holds, or at the end', () => {
    const model = session()
    // The desktop sees: api, pinned, docs, shell, shared, early, chat. Index 6 drops before chat.
    expect(move(model, 'drop-before-a-row-main-does-not-hold', DESKTOP, true)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-shell',
        'tab-shared',
        'tab-docs',
        'tab-chat'
      ]
    })
    expect(move(model, 'drop-past-the-end', DESKTOP, true)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-shell',
        'tab-shared',
        'tab-chat',
        'tab-docs'
      ]
    })
  })

  it('reorder when the row is named once, and refuse an order that drops it', () => {
    const model = session()
    expect(move(model, 'reorder-naming-a-row-main-does-not-hold', DESKTOP, true)).toEqual({
      order: [
        'tab-api',
        'tab-pinned',
        'tab-graph',
        'tab-shell',
        'tab-shared',
        'tab-chat',
        'tab-docs'
      ]
    })
    expect(move(model, 'reorder-dropping-a-row-main-does-not-hold', DESKTOP, true)).toEqual({
      refused: 'invalid_tab_order'
    })
  })
})

describe('v1.4.280 terminal row closes', () => {
  it('close the pane for a split pane row, even in a pinned tab', async () => {
    const { closesTab, model } = await close(session(), 'close-a-pane-of-a-pinned-split-tab')
    expect(closesTab).toBe(false)
    const api = model.workspaces[WS]!.tabs.find((tab) => tab.id === 'tab-api')
    expect(api?.kind === 'terminal' && api.panes.root).toEqual({ type: 'leaf', leafId: leaf('a3') })
  })

  it.each(['close-a-pinned-split-tab', 'close-the-only-pane-of-a-pinned-tab'] as const)(
    'refuse %s with terminal_tab_pinned and change nothing',
    async (name) => {
      const before = session()
      const { refused, model } = await close(before, name)
      expect(refused).toBe('terminal_tab_pinned')
      expect(model.workspaces[WS]).toEqual(before.workspaces[WS])
    }
  )

  it('close the tab for any other terminal row', async () => {
    const { closesTab, model } = await close(session(), 'close-a-terminal-tab')
    expect(closesTab).toBe(true)
    expect(order(model)).toEqual(BEFORE.filter((id) => id !== 'tab-shell'))
  })
})

describe('v1.4.280 terminal creates naming their own tab and pane ids', () => {
  it('start the pane main holds without writing', async () => {
    expect(await create(session(), 'create-the-pane-main-holds')).toMatchObject({
      reply: 'started',
      written: false
    })
  })

  it('create a tab for ids main does not hold', async () => {
    const created = await create(session(), 'create-a-new-tab')
    expect(created).toMatchObject({
      reply: 'started',
      written: true,
      panes: { type: 'leaf', leafId: leaf('b2') }
    })
    expect(created.after.groups[0]!.tabOrder).toContain('tab-new')
  })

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

  it('start, not duplicate, a tab named by its tab id when that differs from its entity id', () => {
    const model = session()
    const workspace = model.workspaces[WS]!
    const tabs = workspace.tabs.map((tab) =>
      tab.id === 'tab-shell' ? { ...tab, entityId: 'shell-entity' } : tab
    )
    const renamed = { ...model, workspaces: { [WS]: { ...workspace, tabs } } }
    expect(
      heldTabAdmission(renamed, {
        type: 'createTerminalTab',
        workspace: WS,
        tabId: 'tab-shell',
        leafId: leaf('a4')
      })
    ).toBe('exists')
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
