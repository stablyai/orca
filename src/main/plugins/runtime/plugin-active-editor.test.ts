import { afterEach, expect, it, vi } from 'vitest'
import type { PluginEditorSnapshot } from '../../../shared/plugins/view/plugin-view-protocol'
import { pluginEventCapabilityGranted } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { executePluginHostCall } from '../workers/host-api/plugin-host-methods'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeDelegate, watchPluginWorkspaceContext } from './plugin-runtime-binding'

const worktreeId = 'repo::/project'
const editor = { path: 'src/task.py', languageId: 'python', dirty: false }
const snapshot: PluginEditorSnapshot = {
  worktreeId,
  executionHostId: 'local',
  root: '/project',
  tabId: 'one',
  editor
}

function fixture(root = '/project') {
  let current: PluginEditorSnapshot | null = snapshot
  const delegate = pluginRuntimeDelegate(
    {
      resolveActiveWorktreeContext: async () => ({
        worktreeId,
        executionHostId: 'local',
        path: root,
        branch: 'main',
        displayName: 'Project'
      }),
      listTerminals: async () => ({ terminals: [] }),
      listAgentTasksByPaneKey: () => ({}),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    },
    () => [],
    undefined,
    () => current
  )
  const services = bindPluginHostServices({
    delegate,
    pluginsDataDir: '',
    renderer: {
      openFile: async () => {},
      runAction: async () => {},
      openFolderWorkspace: async () => {},
      saveFile: async (target) => {
        if (
          target.worktreeId !== worktreeId ||
          target.executionHostId !== 'local' ||
          target.root !== root ||
          target.relativePath !== current?.editor.path
        ) {
          throw new Error('wrong target')
        }
      }
    }
  })
  return {
    delegate,
    set: (value: PluginEditorSnapshot | null) => {
      current = value
    },
    save: (path: string, writable: boolean) =>
      executePluginHostCall({
        pluginId: 'test.writer',
        surface: 'worker',
        method: 'editor.save',
        params: { path },
        grantedCapabilities: writable ? ['workspace:write'] : ['workspace:read'],
        services,
        audit: { record: async () => {} }
      }),
    read: (readable: boolean) =>
      executePluginHostCall({
        pluginId: 'test.reader',
        surface: 'panel',
        method: 'workspace.readContext',
        params: {},
        grantedCapabilities: readable ? ['workspace:read'] : [],
        services
      })
  }
}

afterEach(() => {
  vi.useRealTimers()
})

it('gates saves separately and rejects non-relative or ambiguous targets before dispatch', async () => {
  const { save } = fixture()
  await expect(save('src/task.py', false)).resolves.toMatchObject({
    ok: false,
    code: 'capability_denied'
  })
  for (const path of [
    '',
    '../task.py',
    'src/../task.py',
    'src/./task.py',
    'src//task.py',
    'src/task.py/',
    'src/\0task.py',
    '/task.py',
    'C:/task.py',
    'C:\\task.py',
    'src\\..\\task.py'
  ]) {
    await expect(save(path, true)).resolves.toMatchObject({ ok: false, code: 'invalid_params' })
  }
  await expect(save('src/task.py', true)).resolves.toEqual({ ok: true, value: { saved: true } })
})

it('uses the workspace host’s filename rules for context and saves', async () => {
  const posix = fixture()
  const windows = fixture('C:\\project')
  for (const path of ['src/a:b.ts', 'src/aux.ts', 'file.', 'file ', 'src/<a>"|?*']) {
    posix.set({ ...snapshot, editor: { ...editor, path } })
    expect(await posix.read(true)).toMatchObject({ value: { activeEditor: { path } } })
    expect(await posix.save(path, true)).toEqual({ ok: true, value: { saved: true } })
    expect(await windows.save(path, true)).toMatchObject({ ok: false, code: 'invalid_params' })
  }
})

it('does not attach the editor of a same-id, same-root host selected during lookup', async () => {
  const { delegate, set } = fixture()
  const pending = delegate.resolveActiveWorktreeContext()
  set({ ...snapshot, executionHostId: 'runtime:other' })
  expect(await pending).toEqual({
    worktreeId,
    executionHostId: 'local',
    path: '/project',
    branch: 'main',
    displayName: 'Project'
  })
})

it('exposes only the focused workspace file and only with read access', async () => {
  const { read, set } = fixture()
  await expect(read(false)).resolves.toMatchObject({ ok: false, code: 'capability_denied' })
  await expect(read(true)).resolves.toEqual({
    ok: true,
    value: { branch: 'main', displayName: 'Project', terminals: [], activeEditor: editor }
  })
  set({ ...snapshot, root: '/another' })
  await expect(read(true)).resolves.toMatchObject({ value: { activeEditor: null } })
  set(null)
  await expect(read(true)).resolves.toMatchObject({ value: { activeEditor: null } })
})

it('coalesces tab changes, includes dirty transitions and clears both subscribed views', async () => {
  vi.useFakeTimers()
  const { delegate, set } = fixture()
  const seen: unknown[] = []
  let changed = () => {}
  const stop = watchPluginWorkspaceContext({
    delegate,
    delayMs: 100,
    events: {
      wantsEvent: (event) => pluginEventCapabilityGranted(event, ['workspace:read']),
      emitEvent: (event, payload) => seen.push([event, payload])
    },
    onSessionWritten: () => () => {},
    onStateWritten: () => () => {},
    onEditorChanged: (notify) => {
      changed = notify
      return () => {}
    }
  })
  expect(pluginEventCapabilityGranted('workspace.changed', ['workspace:write'])).toBe(false)
  expect(pluginEventCapabilityGranted('editor.active.changed', ['workspace:write'])).toBe(false)
  changed()
  await vi.advanceTimersByTimeAsync(70)
  const dirty = { ...editor, dirty: true }
  set({ ...snapshot, tabId: 'two', editor: dirty })
  changed()
  await vi.advanceTimersByTimeAsync(70)
  expect(seen).toEqual([])
  await vi.advanceTimersByTimeAsync(30)
  changed()
  await vi.advanceTimersByTimeAsync(100)
  set(snapshot)
  changed()
  await vi.advanceTimersByTimeAsync(100)
  set(null)
  changed()
  await vi.advanceTimersByTimeAsync(100)
  stop()
  expect(seen).toEqual(
    [dirty, editor, null].flatMap((activeEditor) => [
      ['editor.active.changed', { activeEditor }],
      [
        'workspace.changed',
        {
          context: {
            workspaceId: worktreeId,
            branch: 'main',
            displayName: 'Project',
            terminals: [],
            activeEditor
          }
        }
      ]
    ])
  )
})
