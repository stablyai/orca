// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TabGroupStripActions } from '@/components/tab-group/panel/TabGroupStripActions'
import { TabWindowStripChips } from '@/components/tab-group/panel/TabWindowStripChips'
import {
  setWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { createMockHost } from '../../../../../shared/plugins/declarative/testing/testing-host'
import { mountWorker } from '../../../../../shared/plugins/declarative/testing/testing-worker'
import type { PluginWorkerOrcaApi } from '../../../../../shared/plugins/workers/plugin-worker-orca-api'
import { PluginEditorActions } from './PluginEditorActions'
import { pluginEditorSnapshot } from './plugin-active-editor'

const declineConfirmation = async () => false

afterEach(() => {
  cleanup()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function fixture() {
  const worktreeId = 'project::C:\\project'
  const received: unknown[] = []
  const worker = await mountWorker(
    {
      default(orca: PluginWorkerOrcaApi) {
        orca.commands.register('run', (args) => received.push(args))
      }
    },
    { host: createMockHost({}, ['workspace:read']), events: [], hooks: [], commands: ['run'] }
  )
  vi.stubGlobal('api', {
    plugins: {
      invokeCommand: ({ commandId, args }: { commandId: string; args: unknown }) =>
        worker.command(commandId, args)
    }
  })
  usePluginPanelsStore.getState().setPlugins([
    {
      pluginKey: 'demo.runner',
      name: 'Runner',
      publisher: 'demo',
      version: '1.0.0',
      status: 'idle',
      needsReconsent: false,
      consentFingerprint: 'approved',
      isDev: false,
      official: false,
      bundled: false,
      panels: [],
      hasWorker: true,
      restarts: 0,
      capabilities: [{ kind: 'workspace:read', description: 'Read' }],
      commands: [
        {
          id: 'run',
          title: 'Run',
          context: 'workspace',
          keybindings: [],
          handler: { type: 'worker' }
        }
      ],
      editorActions: [
        { command: 'run', title: 'Test file', icon: 'bug' },
        {
          command: 'run',
          title: 'Run file',
          icon: 'play',
          languages: ['python'],
          group: 'navigation'
        }
      ]
    }
  ])
  const file = {
    id: 'file',
    worktreeId,
    filePath: 'C:\\project\\src\\task.py',
    relativePath: 'task.py',
    language: 'python',
    mode: 'edit' as const,
    isDirty: true
  }
  const tab = {
    id: 'tab',
    worktreeId,
    groupId: 'group',
    entityId: 'file',
    contentType: 'editor' as const,
    label: 'task.py',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), pluginSystemEnabled: true },
    worktreesByRepo: {
      project: [makeWorktree({ id: worktreeId, repoId: 'project', path: 'C:\\project' })]
    },
    activeView: 'terminal',
    activeWorktreeId: worktreeId,
    activeWorkspaceKey: `worktree:${worktreeId}`,
    activeGroupIdByWorktree: { [worktreeId]: 'group' },
    groupsByWorktree: {
      [worktreeId]: [{ id: 'group', worktreeId, activeTabId: 'tab', tabOrder: ['tab'] }]
    },
    unifiedTabsByWorktree: { [worktreeId]: [tab] },
    openFiles: [file]
  })
  return { worktreeId, worker, received, file, tab }
}

it('fits only whole plugin actions in a narrow TabGroupStripActions slot', async () => {
  const { worktreeId, worker } = await fixture()
  const [plugin] = usePluginPanelsStore.getState().plugins
  usePluginPanelsStore.getState().setPlugins([
    {
      ...plugin,
      editorActions: Array.from({ length: 8 }, (_, index) => ({
        command: 'run',
        title: `Run ${index}`,
        icon: 'play' as const
      }))
    }
  ])
  const bounds = vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect')
  for (const [space, count] of [
    [0, 0],
    [49, 1],
    [50, 2],
    [206, 8]
  ]) {
    bounds.mockReturnValue(new DOMRect(0, 0, space, 24))
    const strip = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <TabGroupStripActions worktreeId={worktreeId} groupId="group" isFocused hasSplitGroups />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    expect(strip.queryAllByRole('button', { name: /^Run \d/ })).toHaveLength(count)
    expect(strip.getByRole('button', { name: 'Pane Actions' })).toBeDefined()
    strip.unmount()
  }
  await worker.deactivate()
})

it('reserves Pane Actions before the tab minimum beside detached windows', async () => {
  const { worktreeId, worker } = await fixture()
  useAppStore.setState({
    repos: [
      { id: 'project', path: 'C:\\project', displayName: 'Project', badgeColor: '', addedAt: 0 }
    ]
  })
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: {},
    splitByWorkspace: {
      [workspaceIdentityForRenderer(worktreeId, 'local')]: [
        { windowKey: 'w2', tabIds: ['two'] },
        { windowKey: 'w3', tabIds: ['three'] }
      ]
    }
  })
  for (const [width, expectedMinimum] of [
    [243, 51],
    [320, 116]
  ]) {
    vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLDivElement
    ) {
      const measured = this.hasAttribute('data-row')
        ? width
        : this.querySelectorAll(':scope > [data-tab-window-chip]').length * 80
      return new DOMRect(0, 0, measured, 24)
    })
    const strip = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <div data-row="">
            <TabWindowStripChips worktreeId={worktreeId} groupId="group" />
            <TabGroupStripActions
              worktreeId={worktreeId}
              groupId="group"
              isFocused
              hasSplitGroups
            />
          </div>
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    const row = strip.container.querySelector<HTMLElement>('[data-row]')!
    expect(row.querySelectorAll('[data-tab-window-chip]')).toHaveLength(2)
    expect(row.querySelector('[data-plugin-editor-actions]')).not.toBeNull()
    expect(strip.getByRole('button', { name: 'Pane Actions' })).toBeDefined()
    const tabMinimum = Number.parseFloat(row.style.getPropertyValue('--plugin-tab-min'))
    expect(tabMinimum).toBe(expectedMinimum)
    expect(width - 160 - tabMinimum).toBeGreaterThanOrEqual(24 + 8)
    strip.unmount()
  }
  await worker.deactivate()
})

it('gives the registered worker only the front file and hides actions away from it', async () => {
  const { worktreeId, worker, received, file, tab } = await fixture()
  vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 50, 24)
  )
  const { getAllByRole, queryByRole } = render(
    <TooltipProvider>
      <PluginEditorActions worktreeId={worktreeId} />
    </TooltipProvider>
  )
  expect(pluginEditorSnapshot(useAppStore.getState())?.editor).toEqual({
    path: 'src/task.py',
    languageId: 'python',
    dirty: true
  })
  const buttons = getAllByRole('button')
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
    'Run file',
    'Test file'
  ])
  fireEvent.click(buttons[0])
  expect(received).toEqual([{ path: 'src/task.py', languageId: 'python' }])
  act(() => useAppStore.setState({ activeView: 'settings' }))
  expect(queryByRole('button')).toBeNull()
  act(() =>
    useAppStore.setState({
      activeView: 'terminal',
      unifiedTabsByWorktree: { [worktreeId]: [{ ...tab, contentType: 'terminal' }] }
    })
  )
  expect(pluginEditorSnapshot(useAppStore.getState())).toBeNull()
  expect(queryByRole('button')).toBeNull()
  act(() =>
    useAppStore.setState({
      unifiedTabsByWorktree: { [worktreeId]: [tab] },
      openFiles: [{ ...file, filePath: 'C:\\elsewhere\\task.py' }]
    })
  )
  expect(pluginEditorSnapshot(useAppStore.getState())).toBeNull()
  expect(queryByRole('button')).toBeNull()
  await worker.deactivate()
})
