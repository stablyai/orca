import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { openRuntimeFileWithDefaultApp } from '@/runtime/files/reads/runtime-file-default-app-open'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  FileTreePath,
  ResolveTerminalPath
} from '../../../../../../shared/rpc-contract/filesystem/files-params'
import { HostFileRefusal } from '@/lib/files/open/host-file-refusal'
import {
  getTerminalFileContext,
  getTerminalFileSystemOpenOwnerHostId
} from '../../host-files/terminal-file-path-mapping'
import { resolveHostWorkspaceFile } from '@/lib/files/open/terminal-host-workspace-file'
import { buildFileLinkActions } from './terminal-file-link-actions'
import { resolveTerminalRevealTarget } from './terminal-file-link-reveal'
import type { FileOpenFailure } from '@/lib/files/open/terminal-file-open-failure'
import { openDetectedFolder } from './terminal-folder-open'

vi.mock(import('@/runtime/rpc/calls/runtime-rpc-call'), async (original) => ({
  ...(await original()),
  callRuntimeRpc: vi.fn()
}))

const workspace = {
  worktreeId: 'folder:proj',
  worktreePath: '/home/me/proj',
  runtimeEnvironmentId: 'wsl:ubuntu'
}
const owner = 'runtime:wsl%3Aubuntu'
const filePath = '/home/me/proj/README.md'
const relative = {
  relativeLinkPath: './README.md',
  relativeLinkCwd: '/home/me/proj',
  terminalHandle: 'term-1'
}
const stat = { isDirectory: false, size: 42, mtime: 1 }
const initial = useAppStore.getState()
const outcomes: (
  | FileOpenFailure['verdict']
  | { open: string; host: string; options?: { directoryOnly?: boolean } }
  | { reveal: string; host: string }
)[] = []
const onFailure = (failure: FileOpenFailure): void => {
  outcomes.push(failure.verdict)
}

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
  vi.stubGlobal('window', {
    api: {
      shell: {
        openFilePath: async (
          open: string,
          host: string,
          _location?: unknown,
          options?: { directoryOnly?: boolean }
        ) => {
          outcomes.push(options ? { open, host, options } : { open, host })
          return true
        },
        openInFileManager: async (reveal: string, host: string) => {
          outcomes.push({ reveal, host })
          return { ok: true }
        }
      }
    }
  })
  registerWindowsPathAccessEnvironments(() => [
    {
      id: 'wsl:ubuntu',
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 7000, remotePort: 7001 }
    }
  ])
  useAppStore.setState({
    activeWorktreeId: workspace.worktreeId,
    activeWorkspaceExecutionHostId: owner,
    wslHostStatuses: {}
  })
})

afterEach(() => {
  useAppStore.setState(initial, true)
  registerWindowsPathAccessEnvironments(() => useAppStore.getState().runtimeEnvironments)
  vi.unstubAllGlobals()
  vi.mocked(callRuntimeRpc).mockReset()
  outcomes.length = 0
})

function wslContext() {
  return getTerminalFileContext(
    workspace.worktreeId,
    workspace.worktreePath,
    workspace.runtimeEnvironmentId
  )
}

function reveal(link: Partial<typeof relative> = {}, executionHostId: ExecutionHostId = owner) {
  const actions = buildFileLinkActions(
    filePath,
    null,
    null,
    { ...workspace, ...link, onOpenFailure: onFailure },
    { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu', executionHostId }
  )
  return actions.secondaryActions?.find((action) => action.external)?.run()
}

it('refuses an absolute WSL path when the distro status is unknown and its host cannot answer', async () => {
  vi.mocked(callRuntimeRpc).mockRejectedValueOnce(new Error('Disconnected'))
  await reveal()
  expect(outcomes).toEqual(['unverifiable'])
})

it('refuses a confined WSL reveal even when stat follows a symlink successfully', async () => {
  vi.mocked(callRuntimeRpc).mockResolvedValue(stat)
  const target = await resolveTerminalRevealTarget(
    wslContext(),
    filePath,
    { ...workspace, confineTo: workspace },
    beginLinkOpenRequest()
  )
  expect(target).toBeNull()
})

it('reveals a metadata-only file outside the workspace by its host-resolved path', async () => {
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, _method, params) => {
    const { pathText, existenceOnly } = ResolveTerminalPath.parse(params)
    if (!existenceOnly || (pathText !== '~/report' && pathText !== '/home/me/report')) {
      throw new Error('EACCES')
    }
    return {
      worktree: workspace.worktreeId,
      absolutePath: '/data/report',
      relativePath: null,
      exists: true,
      isDirectory: false
    }
  })
  for (const path of ['~/report', '/home/me/report']) {
    const target = await resolveTerminalRevealTarget(
      wslContext(),
      path,
      workspace,
      beginLinkOpenRequest()
    )
    expect(target?.mappedFilePath).toBe('/data/report')
  }
})

it('allows an outside WSL directory for reveal only, keeping ordinary existence checks restricted', async () => {
  const path = '/tmp/build-artifacts'
  const context = wslContext()
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, _method, params) => {
    const { pathText, existenceOnly } = ResolveTerminalPath.parse(params)
    if (!existenceOnly || pathText !== path) {
      throw new Error('Expected a metadata-only lookup of the directory')
    }
    return {
      worktree: workspace.worktreeId,
      absolutePath: path,
      relativePath: null,
      exists: true,
      isDirectory: true
    }
  })
  await expect(resolveHostWorkspaceFile(context, path, { existenceOnly: true })).rejects.toThrow(
    HostFileRefusal
  )
  const target = await resolveTerminalRevealTarget(context, path, workspace, beginLinkOpenRequest())
  expect(target?.mappedFilePath).toBe('/tmp/build-artifacts')
})

it('shows a folder-unavailable toast with Reveal when opening an outside WSL directory', async () => {
  const path = '/tmp/build-artifacts'
  const toastError = vi.spyOn(toast, 'error').mockImplementation(() => '')
  try {
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce({
      worktree: workspace.worktreeId,
      absolutePath: path,
      relativePath: null,
      exists: true,
      isDirectory: true
    })
    const actions = buildFileLinkActions(
      '~/build-artifacts/',
      null,
      null,
      { ...workspace, onOpenFailure: onFailure },
      { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu', executionHostId: owner }
    )
    actions.alternate?.run()
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    const [message, options] = toastError.mock.calls[0]
    expect(message).toBe(`This computer can't open the folder ${path}`)
    const action = options?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) {
      throw new Error('Expected Reveal toast action')
    }
    expect(action).toMatchObject({ label: 'Reveal in File Explorer' })
    expect(outcomes).toEqual([])
    const pending = Promise.withResolvers<unknown>()
    vi.mocked(callRuntimeRpc).mockReturnValueOnce(pending.promise)
    const pendingReveal = reveal(relative)
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce({
      worktree: workspace.worktreeId,
      absolutePath: path,
      relativePath: null,
      exists: true,
      isDirectory: true
    })
    Reflect.apply(action.onClick, undefined, [])
    pending.resolve({
      worktree: workspace.worktreeId,
      absolutePath: '/home/me/proj/sub/README.md',
      relativePath: 'sub/README.md',
      exists: true,
      isDirectory: false
    })
    await pendingReveal
    await vi.waitFor(() => expect(outcomes).toEqual([{ reveal: path, host: owner }]))
    vi.mocked(callRuntimeRpc).mockRejectedValueOnce(new Error('Disconnected'))
    Reflect.apply(action.onClick, undefined, [])
    await vi.waitFor(() =>
      expect(outcomes).toEqual([{ reveal: path, host: owner }, 'unverifiable'])
    )
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce({
      worktree: workspace.worktreeId,
      absolutePath: path,
      relativePath: null,
      exists: true,
      isDirectory: false
    })
    Reflect.apply(action.onClick, undefined, [])
    await vi.waitFor(() =>
      expect(outcomes).toEqual([{ reveal: path, host: owner }, 'unverifiable', 'unavailable'])
    )
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce({
      worktree: workspace.worktreeId,
      absolutePath: path,
      relativePath: null,
      exists: true,
      isDirectory: true
    })
    const originalOpenInFileManager = window.api.shell.openInFileManager
    window.api.shell.openInFileManager = async () => {
      throw new Error('IPC failed')
    }
    toastError.mockClear()
    try {
      Reflect.apply(action.onClick, undefined, [])
      await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith('Could not reveal the file.'))
    } finally {
      window.api.shell.openInFileManager = originalOpenInFileManager
    }
    expect(outcomes).toEqual([{ reveal: path, host: owner }, 'unverifiable', 'unavailable'])
    useAppStore.setState({
      wslHostStatuses: {
        'wsl:ubuntu': {
          environmentId: 'wsl:ubuntu',
          distro: 'Ubuntu',
          state: 'distro-stopped',
          detail: null
        }
      }
    })
    toastError.mockClear()
    const rpcCallsBeforeStopped = vi.mocked(callRuntimeRpc).mock.calls.length
    Reflect.apply(action.onClick, undefined, [])
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError.mock.calls[0][1]).toMatchObject({ description: 'Ubuntu is stopped' })
    expect(callRuntimeRpc).toHaveBeenCalledTimes(rpcCallsBeforeStopped)
    expect(outcomes).toEqual([{ reveal: path, host: owner }, 'unverifiable', 'unavailable'])
  } finally {
    toastError.mockRestore()
  }
})

it('requires the host to verify the mapped fallback after a live cwd miss', async () => {
  const files = new Set<string>()
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params) => {
    if (method === 'files.resolveTerminalPath') {
      const { pathText, terminal, cwd } = ResolveTerminalPath.parse(params)
      if (pathText !== './README.md' || terminal !== 'term-1' || cwd !== '/home/me/proj') {
        throw new Error('Unexpected relative link')
      }
      return {
        worktree: workspace.worktreeId,
        absolutePath: '/home/me/proj/sub/README.md',
        relativePath: 'sub/README.md',
        exists: files.has('sub/README.md'),
        isDirectory: false
      }
    }
    if (files.has(FileTreePath.parse(params).relativePath)) {
      return stat
    }
    throw new Error('ENOENT')
  })
  await reveal(relative)
  files.add('README.md')
  await reveal(relative)
  files.add('sub/README.md')
  await reveal(relative)
  expect(outcomes).toEqual([
    'missing',
    { reveal: '/home/me/proj/README.md', host: owner },
    { reveal: '/home/me/proj/sub/README.md', host: owner }
  ])
})

it('keeps SSH, conflicting source hosts and unscoped runtimes out of the Windows shell', async () => {
  const context = wslContext()
  expect(getTerminalFileSystemOpenOwnerHostId(context)).toBe('runtime:wsl%3Aubuntu')
  expect(getTerminalFileSystemOpenOwnerHostId({ ...context, connectionId: 'prod' })).toBeNull()
  expect(getTerminalFileSystemOpenOwnerHostId({ ...context, worktreeId: null })).toBeNull()
  vi.mocked(callRuntimeRpc).mockResolvedValueOnce(stat)
  await reveal({}, 'ssh:prod')
  expect(outcomes).toEqual([])
})

it('never falls back to Explorer after a WSL scratch folder probe fails, but honors explicit opens', async () => {
  const args = {
    ...workspace,
    folderPath: '/home/me/chat-scratch/0123456789abcdef0123456789abcdef/docs',
    hostWorkspaceFile: null,
    sourceHostId: owner,
    systemOpenOwnerHostId: owner,
    isCurrentRequest: beginLinkOpenRequest(),
    onFailure
  } as const
  vi.mocked(callRuntimeRpc).mockRejectedValueOnce(new Error('Disconnected'))
  await openDetectedFolder({ ...args, openWithSystemDefault: false })
  await openDetectedFolder({ ...args, openWithSystemDefault: true })
  expect(outcomes).toEqual([
    'unavailable',
    { open: args.folderPath, host: owner, options: { directoryOnly: true } }
  ])
})

it('discards a host-resolved reveal superseded during live cwd resolution', async () => {
  const pending = Promise.withResolvers<unknown>()
  vi.mocked(callRuntimeRpc).mockReturnValueOnce(pending.promise)
  const result = reveal(relative)
  beginLinkOpenRequest()
  pending.resolve({
    worktree: workspace.worktreeId,
    absolutePath: '/home/me/proj/sub/README.md',
    relativePath: 'sub/README.md',
    exists: true,
    isDirectory: false
  })
  await result
  expect(outcomes).toEqual([])
})

it('treats a default-app open superseded during WSL stat as handled without launching it', async () => {
  const pending = Promise.withResolvers<unknown>()
  vi.mocked(callRuntimeRpc).mockReturnValueOnce(pending.promise)
  const result = openRuntimeFileWithDefaultApp(
    {
      target: { kind: 'environment', environmentId: 'wsl:ubuntu' },
      worktreeId: workspace.worktreeId,
      filePath,
      relativePath: 'README.md'
    },
    { isCurrent: beginLinkOpenRequest() }
  )
  beginLinkOpenRequest()
  pending.resolve(stat)
  expect(await result).toBe(true)
  expect(outcomes).toEqual([])
})
