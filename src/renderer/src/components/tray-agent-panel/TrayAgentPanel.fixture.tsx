import { defineFixture } from '../../component-fixtures/component-fixture'
import type {
  TrayAgentPanelMenuItem,
  TrayAgentPanelState
} from '../../../../shared/tray-agent-panel/tray-agent-panel-ipc'
import type {
  TrayAgentPanelAgent,
  TrayAgentPanelProject,
  TrayAgentPanelSnapshot
} from '../../../../shared/tray-agent-panel/tray-agent-panel-snapshot'
import { TrayAgentPanel } from './TrayAgentPanel'

const MINUTE = 60_000
const now = Date.now()

const menu: TrayAgentPanelMenuItem[] = [
  { type: 'item', action: 'open', label: 'Open Orca' },
  { type: 'separator' },
  { type: 'item', action: 'settings', label: 'Settings' },
  { type: 'item', action: 'updates', label: 'Check for Updates...' },
  { type: 'separator' },
  { type: 'item', action: 'quit-completely', label: 'Quit Completely...' },
  { type: 'item', action: 'quit', label: 'Quit' }
]

function agent(
  paneKey: string,
  partial: Omit<TrayAgentPanelAgent, 'paneKey' | 'tabId' | 'leafId'>
): TrayAgentPanelAgent {
  return { paneKey, tabId: `tab-${paneKey}`, leafId: null, ...partial }
}

const paymentsApi: TrayAgentPanelProject = {
  key: 'local::payments-api',
  name: 'payments-api',
  hostLabel: null,
  counts: { attention: 1, working: 1, done: 1 },
  collapsed: false,
  worktrees: [
    {
      worktreeId: 'payments-api::webhook-retry',
      repoId: 'payments-api',
      hostId: null,
      kind: 'git',
      name: 'webhook-retry',
      branch: 'fix/webhook-retry',
      agents: [
        agent('p1', {
          agentType: 'claude',
          title: 'Review API changes',
          lane: 'attention',
          detail: { kind: 'needs-input' },
          stateStartedAt: now - 2 * MINUTE
        }),
        agent('p2', {
          agentType: 'codex',
          title: 'Fix webhook retry',
          lane: 'working',
          detail: { kind: 'tool', toolName: 'Edit', target: 'retry.ts' },
          stateStartedAt: now - 8 * MINUTE
        })
      ]
    },
    {
      worktreeId: 'payments-api::idempotency',
      repoId: 'payments-api',
      hostId: null,
      kind: 'git',
      name: 'idempotency',
      branch: 'feat/idempotency-keys',
      agents: [
        agent('p3', {
          agentType: 'claude',
          title: 'Add idempotency keys',
          lane: 'done',
          detail: { kind: 'finished', interrupted: false },
          stateStartedAt: now - MINUTE
        })
      ]
    }
  ]
}

const remoteOrca: TrayAgentPanelProject = {
  key: 'ssh:dev-box::orca',
  name: 'orca',
  hostLabel: 'dev-box',
  counts: { attention: 0, working: 1, done: 0 },
  collapsed: false,
  worktrees: [
    {
      worktreeId: 'orca::menu-bar-agents',
      repoId: 'orca',
      hostId: 'ssh:dev-box',
      kind: 'git',
      name: 'menu-bar-agents',
      branch: 'feat/menu-bar-agents',
      agents: [
        agent('o1', {
          agentType: 'claude',
          title: 'Menu bar agent panel',
          lane: 'working',
          detail: { kind: 'tool', toolName: 'Bash', target: 'pnpm tc:node' },
          stateStartedAt: now - 12 * MINUTE
        })
      ]
    }
  ]
}

const landingPage: TrayAgentPanelProject = {
  key: 'local::landing-page',
  name: 'landing-page',
  hostLabel: null,
  counts: { attention: 0, working: 1, done: 0 },
  collapsed: true,
  worktrees: [
    {
      worktreeId: 'landing-page',
      repoId: 'landing-page',
      hostId: null,
      kind: 'folder-workspace',
      name: 'landing-page',
      branch: null,
      agents: [
        agent('l1', {
          agentType: 'claude',
          title: 'Hero copy tweaks',
          lane: 'working',
          detail: { kind: 'tool', toolName: 'Read', target: 'index.tsx' },
          stateStartedAt: now - 3 * MINUTE
        })
      ]
    }
  ]
}

function installPanelApi(snapshot: TrayAgentPanelSnapshot): void {
  const state: TrayAgentPanelState = { snapshot, menu }
  window.api.trayPanel = {
    getState: () => Promise.resolve(state),
    onState: () => () => {},
    revealAgent: () => Promise.resolve(),
    openWorktree: () => Promise.resolve(),
    setProjectCollapsed: () => Promise.resolve(),
    runMenuAction: () => Promise.resolve(),
    reportHeight: () => Promise.resolve(),
    close: () => Promise.resolve(),
    isOpen: () => Promise.resolve(false),
    onOpenChanged: () => () => {},
    onReveal: () => () => {},
    consumePendingReveal: () => Promise.resolve(null)
  }
}

export const projects = defineFixture({
  width: 360,
  setup: () =>
    installPanelApi({
      counts: { attention: 1, working: 3, done: 1 },
      showProjectHeaders: true,
      projects: [paymentsApi, remoteOrca, landingPage]
    }),
  render: () => <TrayAgentPanel />
})

export const singleProject = defineFixture({
  width: 360,
  setup: () =>
    installPanelApi({
      counts: paymentsApi.counts,
      showProjectHeaders: false,
      projects: [paymentsApi]
    }),
  render: () => <TrayAgentPanel />
})

export const empty = defineFixture({
  width: 360,
  setup: () =>
    installPanelApi({
      counts: { attention: 0, working: 0, done: 0 },
      showProjectHeaders: false,
      projects: []
    }),
  render: () => <TrayAgentPanel />
})
