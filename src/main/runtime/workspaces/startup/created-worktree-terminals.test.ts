import { expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { WorktreeSetupLaunch } from '#shared/worktree/creation/launch-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { mergeFolderWorkspace } from '../../../workspaces/catalog/folder-workspace-model'
import { createRuntimeFolderWorktree } from '../creation/runtime-folder-worktree-create'
import {
  startRuntimeLocalWorktreeTerminals,
  type RuntimeLocalWorktreeTerminalPorts
} from './runtime-local-worktree-terminal-startup'
import type { WorktreeStartupFollowup } from './runtime-worktree-agent-startup'

const PROMPT = 'Private prompt: do not echo 12345'
const SETUP: WorktreeSetupLaunch = { runnerScriptPath: '/tmp/setup.sh', envVars: {} }
const REPO: Repo = {
  id: 'repo-1',
  path: '/tmp/folder',
  displayName: 'Folder',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'folder'
}

function folderMeta(updates: Partial<WorktreeMeta> = {}): WorktreeMeta {
  const base: WorktreeMeta = {
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    displayName: 'Folder',
    comment: '',
    isUnread: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  return Object.assign(base, updates)
}

const WORKTREE = mergeFolderWorkspace(REPO, 'repo-1::/tmp/folder', folderMeta())
const TERMINAL: RuntimeTerminalCreate = {
  handle: 'terminal-1',
  worktreeId: WORKTREE.id,
  title: null,
  tabId: 'tab-1',
  paneKey: 'pane-1',
  ptyId: 'pty-1',
  surface: 'background'
}

function createFixture(deliver: () => Promise<boolean>) {
  const events: string[] = []
  const deliveredPrompts: string[] = []
  const activated = Promise.withResolvers<void>()
  const ports: RuntimeLocalWorktreeTerminalPorts = {
    canSpawn: true,
    provisionInBackground: () => false,
    createTerminal: async () => {
      events.push('create')
      return TERMINAL
    },
    pasteDraft: () => {},
    sendFollowup: (_handle, followup) => {
      events.push('deliver')
      deliveredPrompts.push(followup.prompt)
      return deliver()
    },
    provision: async () => {
      events.push('provision')
      return { setupSpawned: true, setupTerminalHandle: 'setup-1' }
    },
    activate: () => {
      events.push('activate')
      activated.resolve()
    }
  }
  return { ports, events, deliveredPrompts, activated: activated.promise }
}

function startStep(
  deliver: () => Promise<boolean>,
  followup: WorktreeStartupFollowup,
  warning?: string
) {
  const fixture = createFixture(deliver)
  const running = startRuntimeLocalWorktreeTerminals({
    request: { activate: true, awaitTerminalProvisioning: true },
    repo: { id: REPO.id },
    worktree: WORKTREE,
    setup: SETUP,
    ...(warning ? { warning } : {}),
    startup: { command: `${followup.agent} -- prompt` },
    startupFollowup: followup,
    createdWithAgent: followup.agent,
    ports: fixture.ports
  })
  return { ...fixture, running }
}

it('warns and keeps the Step pane when delivery is refused after provisioning and activation', async () => {
  const delivery = Promise.withResolvers<boolean>()
  const fixture = startStep(
    () => delivery.promise,
    { agent: 'step', prompt: PROMPT },
    'Existing warning.'
  )

  await fixture.activated
  expect(fixture.events).toEqual(['create', 'deliver', 'provision', 'activate'])
  delivery.resolve(false)
  const result = await fixture.running

  expect(result).toMatchObject({
    didSpawnStartup: true,
    didSpawnSetup: true,
    startupTerminalHandle: 'terminal-1',
    startupTerminalTabId: 'tab-1',
    startupTerminalPaneKey: 'pane-1',
    startupTerminalPtyId: 'pty-1',
    startupTerminalPromptNotSubmitted: true,
    warning: expect.stringContaining('Existing warning.')
  })
  expect(fixture.deliveredPrompts).toEqual([PROMPT])
  expect(JSON.stringify(result)).not.toContain(PROMPT)
})

it('warns without leaking the prompt or error when Step delivery rejects', async () => {
  const fixture = startStep(() => Promise.reject(new Error(`hidden failure ${PROMPT}`)), {
    agent: 'step',
    prompt: PROMPT
  })
  const result = await fixture.running

  expect(result.warning).toBeTruthy()
  expect(result.startupTerminalPromptNotSubmitted).toBe(true)
  expect(result.didSpawnStartup).toBe(true)
  expect(result.startupTerminalHandle).toBe('terminal-1')
  expect(fixture.deliveredPrompts).toEqual([PROMPT])
  expect(JSON.stringify(result)).not.toContain(PROMPT)
  expect(JSON.stringify(result)).not.toContain('hidden failure')
})

it('leaves an accepted Step follow-up without warning or recovery flag', async () => {
  const fixture = startStep(async () => true, { agent: 'step', prompt: PROMPT })
  const result = await fixture.running

  expect(result.warning).toBeUndefined()
  expect(result.startupTerminalPromptNotSubmitted).toBeUndefined()
  expect(result.didSpawnStartup).toBe(true)
  expect(result.startupTerminalHandle).toBe('terminal-1')
  expect(result.startupTerminalTabId).toBe('tab-1')
  expect(fixture.deliveredPrompts).toEqual([PROMPT])
})

it('keeps non-verified follow-ups in the background without a Step warning', async () => {
  const pending = new Promise<boolean>(() => {})
  const fixture = startStep(() => pending, { agent: 'claude', prompt: PROMPT })
  const result = await fixture.running

  expect(result.warning).toBeUndefined()
  expect(result.startupTerminalPromptNotSubmitted).toBeUndefined()
  expect(result.didSpawnStartup).toBe(true)
  expect(fixture.deliveredPrompts).toEqual([PROMPT])
})

it('carries the refused Step warning and flag on a folder create without setup', async () => {
  const fixture = createFixture(() => {
    throw new Error(`sync failure ${PROMPT}`)
  })
  const store = partialRuntimeStore({
    getSettings: () => ({
      workspaceDir: '/tmp/workspaces',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false
    }),
    getProjectHostSetups: () => [],
    getProjects: () => [],
    getRepos: () => [REPO],
    getRepo: (id) => (id === REPO.id ? REPO : undefined),
    setWorktreeMeta: (_target, updates) => folderMeta(updates)
  })

  const result = await createRuntimeFolderWorktree({
    request: { repoSelector: 'repo-1', name: 'Folder', activate: true },
    repo: REPO,
    startup: { command: 'step -- prompt' },
    startupFollowup: { agent: 'step', prompt: PROMPT },
    createdWithAgent: 'step',
    deps: {
      store,
      terminals: fixture.ports,
      invalidateResolvedWorktrees: () => {},
      notifyWorktreesChanged: () => {},
      emitCreated: () => {},
      activate: () => {}
    }
  })

  expect(result.startupTerminal).toMatchObject({
    spawned: true,
    handle: 'terminal-1',
    tabId: 'tab-1',
    paneKey: 'pane-1',
    ptyId: 'pty-1',
    promptNotSubmitted: true,
    surface: 'background'
  })
  expect(result.warning).toBeTruthy()
  expect(JSON.stringify(result)).not.toContain(PROMPT)
  expect(fixture.deliveredPrompts).toEqual([PROMPT])
})
