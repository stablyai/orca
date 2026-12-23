// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks: {
  connectionId: string | null
  wslRuntimeDistro: string | null
  worktreePath: string
  previewOutcome: boolean | null
} = vi.hoisted(() => ({
  connectionId: null,
  wslRuntimeDistro: null,
  worktreePath: '',
  previewOutcome: null
}))

vi.mock('./terminal-markdown-drop-preview', () => ({
  captureMarkdownDropPreview: () =>
    mocks.previewOutcome === null ? null : { open: async () => mocks.previewOutcome }
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }
}))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionId: () => mocks.connectionId
}))
vi.mock('@/runtime/files/imports/agent-file-staging', () => ({
  resolveAgentStagingWorktreePath: () => mocks.worktreePath,
  stageClientFilesForAgent: vi.fn()
}))
vi.mock('@/runtime/hosts/preflight/local-preflight-context', () => ({
  getLocalProjectExecutionRuntimeContext: () =>
    mocks.wslRuntimeDistro
      ? { status: 'resolved', runtime: { kind: 'wsl', distro: mocks.wslRuntimeDistro } }
      : undefined
}))

import { handleInternalTerminalFileDrop } from './terminal-drop-handler'
import {
  writeWorkspaceFileDragPaths,
  writeWorkspaceFileDragSource
} from '@/lib/files/drop/workspace-file-drag'

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

type DropCase = {
  name: string
  userAgent: string
  worktreePath: string
  wslRuntimeDistro: string | null
  connectionId: string | null
  executionHostId: 'local' | 'ssh:target-1' | 'runtime:env-1'
  dragged: string[]
  written: string
}

const cases: DropCase[] = [
  {
    name: 'maps a WSL UNC worktree path to its Linux path',
    userAgent: WINDOWS_UA,
    worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: null,
    executionHostId: 'local',
    dragged: ['\\\\wsl.localhost\\Ubuntu\\home\\me\\repo\\notes.txt'],
    written: '/home/me/repo/notes.txt '
  },
  {
    name: 'maps every path of a multi-file drop and quotes the one with a space',
    userAgent: WINDOWS_UA,
    worktreePath: '\\\\wsl$\\Ubuntu\\home\\me\\repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: null,
    executionHostId: 'local',
    dragged: [
      '\\\\wsl$\\Ubuntu\\home\\me\\repo\\a b.txt',
      '\\\\wsl$\\Ubuntu\\home\\me\\repo\\c.txt'
    ],
    written: "'/home/me/repo/a b.txt' /home/me/repo/c.txt "
  },
  {
    name: 'maps a WSL UNC worktree path even when the project runtime is not WSL',
    userAgent: WINDOWS_UA,
    worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
    wslRuntimeDistro: null,
    connectionId: null,
    executionHostId: 'local',
    dragged: ['\\\\wsl$\\ubuntu\\home\\me\\repo\\notes.txt'],
    written: '/home/me/repo/notes.txt '
  },
  {
    name: "keeps another distro's UNC path when dropped on a WSL UNC worktree",
    userAgent: WINDOWS_UA,
    worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
    wslRuntimeDistro: null,
    connectionId: null,
    executionHostId: 'local',
    dragged: ['\\\\wsl.localhost\\Debian\\home\\me\\notes.txt'],
    written: "'\\\\wsl.localhost\\Debian\\home\\me\\notes.txt' "
  },
  {
    name: "keeps another distro's UNC path when dropped on a drive-letter project that runs in WSL",
    userAgent: WINDOWS_UA,
    worktreePath: 'C:\\repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: null,
    executionHostId: 'local',
    dragged: ['\\\\wsl.localhost\\Debian\\home\\me\\notes.txt'],
    written: "'\\\\wsl.localhost\\Debian\\home\\me\\notes.txt' "
  },
  {
    name: 'maps a drive-letter project that runs in WSL to /mnt',
    userAgent: WINDOWS_UA,
    worktreePath: 'C:\\repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: null,
    executionHostId: 'local',
    dragged: ['C:\\repo\\src\\notes.txt'],
    written: '/mnt/c/repo/src/notes.txt '
  },
  {
    name: 'decodes the Windows stand-in for a backslash in a file name on a drive-letter project that runs in WSL',
    userAgent: WINDOWS_UA,
    worktreePath: 'C:\\repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: null,
    executionHostId: 'local',
    dragged: ['C:\\repo\\a\uF05Cb.txt'],
    written: "'/mnt/c/repo/a\\b.txt' "
  },
  {
    name: 'keeps the Windows path for a native Windows shell',
    userAgent: WINDOWS_UA,
    worktreePath: 'C:\\repo',
    wslRuntimeDistro: null,
    connectionId: null,
    executionHostId: 'local',
    dragged: ['C:\\repo\\src\\notes.txt'],
    written: 'C:\\repo\\src\\notes.txt '
  },
  {
    name: 'keeps a macOS path',
    userAgent: MAC_UA,
    worktreePath: '/Users/me/repo',
    wslRuntimeDistro: null,
    connectionId: null,
    executionHostId: 'local',
    dragged: ['/Users/me/repo/notes.txt'],
    written: '/Users/me/repo/notes.txt '
  },
  {
    name: 'keeps a backslash in the file name of an SSH target even when the local project uses WSL',
    userAgent: WINDOWS_UA,
    worktreePath: '/home/me/repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: 'conn-1',
    executionHostId: 'ssh:target-1',
    dragged: ['/home/me/repo/a\\b.txt'],
    written: "'/home/me/repo/a\\b.txt' "
  },
  {
    name: 'keeps a backslash in the file name of a runtime environment even when the local project uses WSL',
    userAgent: WINDOWS_UA,
    worktreePath: '/home/me/repo',
    wslRuntimeDistro: 'Ubuntu',
    connectionId: null,
    executionHostId: 'runtime:env-1',
    dragged: ['/home/me/repo/a\\b.txt'],
    written: "'/home/me/repo/a\\b.txt' "
  }
]

function fakeDataTransfer() {
  const data = new Map<string, string>()
  const types: string[] = []
  return {
    types,
    setData(type: string, value: string) {
      data.set(type, value)
      this.types = [...data.keys()]
    },
    getData(type: string) {
      return data.get(type) ?? ''
    }
  }
}

async function dropOnTerminal(
  executionHostId: DropCase['executionHostId'],
  dragged: string[],
  altKey = false
) {
  const sent: string[] = []
  const container = document.createElement('div')
  const surface = document.createElement('div')
  container.appendChild(surface)
  document.body.appendChild(container)
  const pane = {
    id: 1,
    leafId: 'leaf-1',
    container,
    terminal: { focus: vi.fn() }
  }
  const transport = {
    getPtyId: () => 'pty-1',
    isConnected: () => true,
    getExecutionHostId: () => executionHostId,
    getRuntimeEnvironmentId: () => undefined,
    sendInput: (data: string) => sent.push(data) > 0,
    sendInputAccepted: (data: string) => sent.push(data) > 0,
    isHoldingInput: () => false
  }
  const dataTransfer = fakeDataTransfer()
  writeWorkspaceFileDragPaths(dataTransfer, dragged)
  writeWorkspaceFileDragSource(dataTransfer, {
    executionHostId,
    workspaceId: 'ws-1'
  })

  const fakes = {
    manager: { getPanes: () => [pane], getActivePane: () => pane },
    paneTransports: new Map([[pane.id, transport]]),
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    cwd: undefined,
    dataTransfer,
    dropTarget: surface,
    paneLeafId: 'leaf-1',
    altKey
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads panes and transports through the members faked above.
  const args = fakes as never
  const result = await handleInternalTerminalFileDrop(args)
  return { result, written: sent.join('') }
}

describe('handleInternalTerminalFileDrop target paths', () => {
  beforeEach(() => {
    document.body.replaceChildren()
    mocks.previewOutcome = null
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(cases)(
    '$name',
    async ({
      userAgent,
      worktreePath,
      wslRuntimeDistro,
      connectionId,
      executionHostId,
      dragged,
      written
    }) => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
      mocks.worktreePath = worktreePath
      mocks.wslRuntimeDistro = wslRuntimeDistro
      mocks.connectionId = connectionId

      const drop = await dropOnTerminal(executionHostId, dragged)

      expect(drop.result.status).toBe('pasted')
      expect(drop.written).toBe(written)
    }
  )
})

it.each([
  { consumed: true, written: '' },
  { consumed: false, written: '/repo/guide.md ' }
])('writes a dropped path only when the preview declines it', async ({ consumed, written }) => {
  document.body.replaceChildren()
  mocks.worktreePath = '/repo'
  mocks.wslRuntimeDistro = null
  mocks.connectionId = null
  mocks.previewOutcome = consumed
  try {
    const drop = await dropOnTerminal('local', ['/repo/guide.md'], true)
    expect(drop.result.status).toBe('pasted')
    expect(drop.written).toBe(written)
  } finally {
    mocks.previewOutcome = null
    document.body.replaceChildren()
  }
})
