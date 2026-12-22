import type { Terminal } from '@xterm/xterm'
import { describe, expect, it, vi } from 'vitest'
import {
  getTerminalContextMenuLinkCopyText,
  type TerminalContextMenuLinkTarget
} from './terminal-context-menu-link-target'
import { writeTerminalPathExistence } from '../links/files/terminal-path-exists-cache'

const linkMocks = vi.hoisted(() => ({
  getPosition: vi.fn(),
  findHttp: vi.fn(),
  findFiles: vi.fn(),
  resolveFile: vi.fn()
}))

vi.mock('../input/pointer/terminal-mouse-buffer-position', () => ({
  getTerminalBufferPositionForMouseEvent: linkMocks.getPosition
}))
vi.mock('../../../../../shared/terminal/links/terminal-link-buffer-hit-testing', () => ({
  findTerminalHttpLinkAtBufferPosition: linkMocks.findHttp,
  findTerminalFileLinksAtBufferPosition: linkMocks.findFiles
}))
vi.mock('../links/files/terminal-file-link-target', () => ({
  resolveFileLinkTarget: linkMocks.resolveFile
}))

describe('getTerminalContextMenuLinkCopyText', () => {
  it('copies the full URL for http targets', () => {
    const target: TerminalContextMenuLinkTarget = {
      kind: 'http',
      url: 'https://example.com/path?q=1',
      sourceOwner: { kind: 'local' }
    }
    expect(getTerminalContextMenuLinkCopyText(target)).toBe('https://example.com/path?q=1')
  })

  it('copies the absolute path for file targets', () => {
    const target: TerminalContextMenuLinkTarget = {
      kind: 'file',
      absolutePath: '/tmp/repo/src/main.ts',
      line: 12,
      column: 3,
      pathText: 'src/main.ts:12:3',
      sourceOwner: { kind: 'local' },
      runtimeEnvironmentId: null,
      wslDistro: null
    }
    expect(getTerminalContextMenuLinkCopyText(target)).toBe('/tmp/repo/src/main.ts')
  })
})

// The hit-testing calls are mocked, so only the fields the resolver reads itself exist here.
const terminal: Terminal = Object.assign(Object.create(null), { cols: 80, buffer: { active: {} } })

describe('resolveTerminalContextMenuLinkTarget', () => {
  it('retains the clicked pane host for HTTP link actions', async () => {
    linkMocks.getPosition.mockReturnValue({ x: 1, y: 1 })
    linkMocks.findHttp.mockReturnValue('https://example.com')
    const { resolveTerminalContextMenuLinkTarget } =
      await import('./terminal-context-menu-link-target')
    const sourceOwner = { kind: 'runtime', runtimeEnvironmentId: 'env-1' } as const

    expect(
      resolveTerminalContextMenuLinkTarget(
        terminal,
        { clientX: 1, clientY: 1 },
        {
          startupCwd: '/repo',
          worktreeId: 'repo::/repo',
          worktreePath: '/repo',
          sourceOwner,
          pathExistsCache: new Map()
        }
      )
    ).toEqual({ kind: 'http', url: 'https://example.com', sourceOwner })
  })

  it('retains local WSL routing metadata for file link actions', async () => {
    linkMocks.getPosition.mockReturnValue({ x: 1, y: 1 })
    linkMocks.findHttp.mockReturnValue(null)
    linkMocks.findFiles.mockReturnValue({
      links: [{ pathText: 'src/main.ts:12:3', line: 12, column: 3 }],
      guesses: []
    })
    linkMocks.resolveFile.mockReturnValue({
      absolutePath: '\\\\wsl.localhost\\Ubuntu\\repo\\src\\main.ts',
      line: 12,
      column: 3,
      cacheKey: 'wsl-file',
      isKnownWorktreeRoot: false
    })
    const { resolveTerminalContextMenuLinkTarget } =
      await import('./terminal-context-menu-link-target')
    const sourceOwner = { kind: 'local' } as const

    expect(
      resolveTerminalContextMenuLinkTarget(
        terminal,
        { clientX: 1, clientY: 1 },
        {
          startupCwd: '/repo',
          worktreeId: 'repo::/repo',
          worktreePath: 'C:\\repo',
          runtimeEnvironmentId: null,
          wslDistro: 'Ubuntu',
          sourceOwner,
          pathExistsCache: new Map()
        }
      )
    ).toEqual({
      kind: 'file',
      absolutePath: '\\\\wsl.localhost\\Ubuntu\\repo\\src\\main.ts',
      line: 12,
      column: 3,
      pathText: 'src/main.ts:12:3',
      sourceOwner,
      runtimeEnvironmentId: null,
      wslDistro: 'Ubuntu'
    })
  })

  it('acts on the overlapping reading the host found, not the first or longest one', async () => {
    linkMocks.getPosition.mockReturnValue({ x: 1, y: 1 })
    linkMocks.findHttp.mockReturnValue(null)
    const reading = (pathText: string) => ({ pathText, line: null, column: null })
    linkMocks.findFiles.mockReturnValue({
      links: [reading('src/main.ts-next-row'), reading('src/main.ts')],
      guesses: []
    })
    linkMocks.resolveFile.mockImplementation((parsed: { pathText: string }) => ({
      absolutePath: `/repo/${parsed.pathText}`,
      line: null,
      column: null,
      cacheKey: parsed.pathText,
      isKnownWorktreeRoot: false
    }))
    const { resolveTerminalContextMenuLinkTarget } =
      await import('./terminal-context-menu-link-target')
    const pathExistsCache = new Map()
    writeTerminalPathExistence(pathExistsCache, 'src/main.ts', true)

    expect(
      resolveTerminalContextMenuLinkTarget(
        terminal,
        { clientX: 1, clientY: 1 },
        { startupCwd: '/repo', worktreeId: 'repo::/repo', worktreePath: '/repo', pathExistsCache }
      )
    ).toMatchObject({ absolutePath: '/repo/src/main.ts' })
  })
})
