import { describe, expect, it, vi, beforeEach } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { HostFileRefusal } from '@/components/terminal-pane/host-files/host-file-refusal'
import type * as TerminalHostWorkspaceFileModule from '@/components/terminal-pane/host-files/terminal-host-workspace-file'
import type { ServedSshRuntimeChannelState } from './markdown-ssh-served-channel'

const resolveHostWorkspaceFileMock = vi.fn()
const statRuntimePathMock = vi.fn()
const downloadAndOpenRemoteTerminalFileMock = vi.fn()

vi.mock(
  '@/components/terminal-pane/host-files/terminal-host-workspace-file',
  async (importOriginal) => {
    const actual = await importOriginal<typeof TerminalHostWorkspaceFileModule>()
    return {
      ...actual,
      resolveHostWorkspaceFile: (...args: unknown[]) => resolveHostWorkspaceFileMock(...args)
    }
  }
)

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: (...args: unknown[]) => statRuntimePathMock(...args)
}))

vi.mock('@/components/terminal-pane/links/files/terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: (...args: unknown[]) =>
    downloadAndOpenRemoteTerminalFileMock(...args)
}))

import { resolveRemoteMarkdownFileLink } from './markdown-remote-file-link'
import { openRemoteMarkdownFileWithSystemDefault } from './markdown-remote-file-system-open'
import {
  MARKDOWN_REHYPE_NORMALIZATION_PLUGINS,
  MARKDOWN_REMARK_PLUGINS
} from '../../markdown-preview/render-tree/markdown-preview-plugins'
import { markdownPreviewUrlTransform } from '../../markdown-preview/links/markdown-preview-url-transform'
import { parseMarkdownPreviewDocument } from '../../markdown-preview/document-worker/markdown-preview-document-tree'
import { resolveMarkdownLinkTarget } from './markdown-internal-links'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function collectAnchorHrefs(node: unknown, out: [string, string | undefined][]): void {
  if (!isRecord(node)) {
    return
  }
  if (node.tagName === 'a') {
    const props = isRecord(node.properties) ? node.properties : null
    const raw = typeof props?.href === 'string' ? props.href : undefined
    const firstChild = Array.isArray(node.children) ? node.children[0] : undefined
    const label =
      isRecord(firstChild) && typeof firstChild.value === 'string' ? firstChild.value : ''
    out.push([label, raw === undefined ? undefined : markdownPreviewUrlTransform(raw, 'href')])
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectAnchorHrefs(child, out)
    }
  }
}

function createSshState({ served }: { served: boolean }): ServedSshRuntimeChannelState {
  return {
    runtimeEnvironments: served
      ? [
          {
            id: 'env-ssh-1',
            orcadDeployment: {
              kind: 'ssh',
              sshTargetId: 'ssh-target-1'
            }
          }
        ]
      : [],
    repos: served
      ? [
          { id: 'repo-nested', connectionId: 'ssh-target-2', executionHostId: 'runtime:env-ssh-1' },
          { id: 'repo-1', connectionId: undefined, executionHostId: 'runtime:env-ssh-1' }
        ]
      : [{ id: 'repo-1', connectionId: 'ssh-target-1', executionHostId: 'ssh:ssh-target-1' }],
    worktreesByRepo: {
      ...(served
        ? {
            'repo-nested': [
              {
                id: 'wt-nested-ssh',
                repoId: 'repo-nested',
                path: '/srv/repo',
                hostId: 'ssh:ssh-target-2',
                runtimeOwnerEnvironmentId: 'env-ssh-1'
              }
            ]
          }
        : {}),
      'repo-1': [
        {
          id: served ? 'wt-served' : 'wt-unserved',
          repoId: 'repo-1',
          path: '/srv/repo',
          hostId: served ? 'runtime:env-ssh-1' : 'ssh:ssh-target-1',
          runtimeOwnerEnvironmentId: served ? 'env-ssh-1' : undefined
        }
      ]
    },
    projectGroups: [],
    folderWorkspaces: [],
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null
  }
}

describe('resolveRemoteMarkdownFileLink', () => {
  beforeEach(() => {
    resolveHostWorkspaceFileMock.mockReset()
    statRuntimePathMock.mockReset()
    downloadAndOpenRemoteTerminalFileMock.mockReset()
  })

  it('resolves paired runtime sibling-workspace, granted, and chat-scratch files with hostFileOnly enforced', async () => {
    resolveHostWorkspaceFileMock.mockResolvedValueOnce({
      kind: 'host',
      absolutePath: '/home/user/orca/workspaces/repo-a/docs/README.md',
      worktreeId: 'wt-repo-a',
      worktreePath: '/home/user/orca/workspaces/repo-a',
      executionHostId: 'runtime:env-a',
      isDirectory: false
    })

    const workspaceResult = await resolveRemoteMarkdownFileLink({
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'env-a' },
      sourceWorktreeId: 'wt-docs',
      worktreeRoot: '/home/user/orca/workspaces/docs',
      absolutePath: '/home/user/orca/workspaces/repo-a/docs/README.md'
    })
    expect(resolveHostWorkspaceFileMock).toHaveBeenCalledWith(
      {
        target: { kind: 'environment', environmentId: 'env-a' },
        worktreeId: 'wt-docs',
        worktreePath: '/home/user/orca/workspaces/docs'
      },
      '/home/user/orca/workspaces/repo-a/docs/README.md',
      { hostFileOnly: true }
    )
    expect(workspaceResult).toEqual({
      kind: 'workspace-file',
      worktreeId: 'wt-repo-a',
      worktreePath: '/home/user/orca/workspaces/repo-a',
      executionHostId: 'runtime:env-a',
      absolutePath: '/home/user/orca/workspaces/repo-a/docs/README.md',
      relativePath: 'docs/README.md',
      runtimeEnvironmentId: 'env-a'
    })

    resolveHostWorkspaceFileMock.mockResolvedValueOnce({
      kind: 'grant',
      absolutePath: '/home/user/notes/report.md',
      grantId: 'grant-9',
      isDirectory: false,
      readOnly: true
    })

    const grantedResult = await resolveRemoteMarkdownFileLink({
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'env-a' },
      sourceWorktreeId: 'wt-docs',
      worktreeRoot: '/home/user/orca/workspaces/docs',
      absolutePath: '/home/user/notes/report.md'
    })
    expect(grantedResult).toEqual({
      kind: 'granted-file',
      worktreeId: 'wt-docs',
      absolutePath: '/home/user/notes/report.md',
      relativePath: '/home/user/notes/report.md',
      runtimeEnvironmentId: 'env-a',
      terminalArtifactGrantId: 'grant-9',
      readOnly: true
    })

    statRuntimePathMock.mockResolvedValueOnce({ size: 42, isDirectory: false, mtime: 1 })
    const scratchPath =
      '/home/user/.config/orca/chat-scratch/0123456789abcdef0123456789abcdef/notes.md'
    const scratchResult = await resolveRemoteMarkdownFileLink({
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'env-a' },
      sourceWorktreeId: 'wt-docs',
      worktreeRoot: '/home/user/orca/workspaces/docs',
      absolutePath: scratchPath
    })
    expect(statRuntimePathMock).toHaveBeenCalledWith(
      {
        target: { kind: 'environment', environmentId: 'env-a' },
        worktreeId: 'wt-docs',
        worktreePath: '/home/user/orca/workspaces/docs'
      },
      scratchPath
    )
    expect(scratchResult).toEqual({
      kind: 'workspace-file',
      worktreeId: 'wt-docs',
      worktreePath: '/home/user/orca/workspaces/docs',
      executionHostId: 'runtime:env-a',
      absolutePath: scratchPath,
      relativePath: scratchPath,
      runtimeEnvironmentId: 'env-a'
    })
  })

  it('routes SSH links through the managed server transport and refuses unserved SSH hosts without probing local fs', async () => {
    const servedState = createSshState({ served: true })
    statRuntimePathMock.mockResolvedValue({ size: 12, isDirectory: false, mtime: 1 })
    downloadAndOpenRemoteTerminalFileMock.mockResolvedValue(true)

    const inAppServed = await resolveRemoteMarkdownFileLink({
      sourceOwner: { kind: 'ssh', connectionId: 'ssh-target-1' },
      sourceWorktreeId: 'wt-legacy-ssh',
      worktreeRoot: '/srv/repo',
      absolutePath: '/srv/repo/docs/guide.md',
      getState: () => servedState
    })
    expect(statRuntimePathMock).toHaveBeenCalledWith(
      {
        target: { kind: 'environment', environmentId: 'env-ssh-1' },
        worktreeId: 'wt-served',
        worktreePath: '/srv/repo'
      },
      '/srv/repo/docs/guide.md'
    )
    expect(inAppServed).toEqual({
      kind: 'workspace-file',
      worktreeId: 'wt-served',
      worktreePath: '/srv/repo',
      executionHostId: 'runtime:env-ssh-1',
      absolutePath: '/srv/repo/docs/guide.md',
      relativePath: 'docs/guide.md',
      runtimeEnvironmentId: 'env-ssh-1'
    })

    await openRemoteMarkdownFileWithSystemDefault({
      sourceOwner: { kind: 'ssh', connectionId: 'ssh-target-1' },
      sourceWorktreeId: 'wt-legacy-ssh',
      worktreeRoot: '/srv/repo',
      absolutePath: '/srv/repo/docs/guide.md',
      openInEditor: null,
      getState: () => servedState
    })
    expect(downloadAndOpenRemoteTerminalFileMock).toHaveBeenCalledWith(
      {
        target: { kind: 'environment', environmentId: 'env-ssh-1' },
        worktreeId: 'wt-served',
        worktreePath: '/srv/repo'
      },
      '/srv/repo/docs/guide.md',
      expect.objectContaining({ isCurrent: expect.any(Function) })
    )

    statRuntimePathMock.mockReset()
    resolveHostWorkspaceFileMock.mockReset()
    downloadAndOpenRemoteTerminalFileMock.mockReset()
    const unservedState = createSshState({ served: false })

    const unservedResult = await resolveRemoteMarkdownFileLink({
      sourceOwner: { kind: 'ssh', connectionId: 'ssh-target-1' },
      sourceWorktreeId: 'wt-unserved',
      worktreeRoot: '/srv/repo',
      absolutePath: '/srv/repo/docs/guide.md',
      getState: () => unservedState
    })
    expect(unservedResult.kind).toBe('error')
    expect(statRuntimePathMock).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFileMock).not.toHaveBeenCalled()

    await openRemoteMarkdownFileWithSystemDefault({
      sourceOwner: { kind: 'ssh', connectionId: 'ssh-target-1' },
      sourceWorktreeId: 'wt-unserved',
      worktreeRoot: '/srv/repo',
      absolutePath: '/srv/repo/docs/guide.md',
      openInEditor: null,
      getState: () => unservedState
    })
    expect(statRuntimePathMock).not.toHaveBeenCalled()
    expect(resolveHostWorkspaceFileMock).not.toHaveBeenCalled()
    expect(downloadAndOpenRemoteTerminalFileMock).not.toHaveBeenCalled()
  })

  it('refuses absent host files without probing the client local filesystem', async () => {
    resolveHostWorkspaceFileMock.mockRejectedValueOnce(
      new HostFileRefusal('File not found on its host: /etc/hosts')
    )

    const result = await resolveRemoteMarkdownFileLink({
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'env-a' },
      sourceWorktreeId: 'wt-docs',
      worktreeRoot: '/home/user/orca/workspaces/docs',
      absolutePath: '/etc/hosts'
    })
    expect(result).toEqual({
      kind: 'error',
      message: 'File not found on its host: /etc/hosts'
    })
    expect(statRuntimePathMock).not.toHaveBeenCalled()
  })
})

describe('Markdown preview link sanitization cross-platform invariant', () => {
  it('keeps the first item definition as data without allowing item: navigation', () => {
    const { tree } = parseMarkdownPreviewDocument(
      [
        '[Task][TASK] [Docs][docs] [Invalid](item:207?host=other)',
        '',
        '[task]: item:207',
        '[task]: item:999',
        '[docs]: https://example.org/',
        '[docs]: item:208'
      ].join('\n')
    )
    const paragraph = tree.children[0]
    const links =
      paragraph?.type === 'element'
        ? paragraph.children.flatMap((child) =>
            child.type === 'element' && child.tagName === 'a' ? [child.properties] : []
          )
        : []
    expect(links).toEqual([{ dataOrcaBotItem: 'item:207' }, { href: 'https://example.org/' }, {}])
  })

  it('preserves same-folder line links as relative paths through preview sanitization', () => {
    const processor = unified()
      .use(remarkParse)
      .use(MARKDOWN_REMARK_PLUGINS)
      .use(remarkRehype)
      .use(MARKDOWN_REHYPE_NORMALIZATION_PLUGINS)
    const source = [
      '[Notes](notes.md:12)',
      '[Docker][docker]',
      '[Other](example:12)',
      '',
      '[docker]: Dockerfile:7:3#L9C2'
    ].join('\n')
    const hrefs: [string, string | undefined][] = []
    collectAnchorHrefs(processor.runSync(processor.parse(source)), hrefs)

    expect(hrefs).toEqual([
      ['Notes', './notes.md:12'],
      ['Docker', './Dockerfile:7:3#L9C2'],
      ['Other', undefined]
    ])
    expect(resolveMarkdownLinkTarget(hrefs[0]?.[1], '/repo/docs/README.md', '/repo')).toMatchObject(
      {
        kind: 'markdown',
        absolutePath: '/repo/docs/notes.md',
        line: 12
      }
    )
    expect(
      resolveMarkdownLinkTarget(hrefs[1]?.[1], 'C:\\repo\\README.md', 'C:\\repo')
    ).toMatchObject({
      kind: 'file',
      relativePath: 'Dockerfile',
      line: 9,
      column: 2
    })
  })

  it('preserves file://, POSIX, and Windows drive paths without double-encoding while stripping unsafe schemes', () => {
    const processor = unified()
      .use(remarkParse)
      .use(MARKDOWN_REMARK_PLUGINS)
      .use(remarkRehype)
      .use(MARKDOWN_REHYPE_NORMALIZATION_PLUGINS)

    const md = [
      '[A](file:///home/user/repo/README.md)',
      '[B](/home/user/repo/README.md)',
      '[C](C:\\repo\\README.md#L10)',
      '[D](javascript:alert(1))',
      '[E](data:text/html,hi)',
      '[F][winref]',
      '[G](//host:80/share/file.md#L1)',
      '[H](C:/repo/my%20notes.md#L10)',
      '[I](C:/repo/100%.md)',
      '[J](C:/repo/c%23.md#L10)',
      '',
      '[winref]: D:\\docs\\guide.md#L4'
    ].join('\n')
    const tree = processor.runSync(processor.parse(md))
    const hrefs: [string, string | undefined][] = []
    collectAnchorHrefs(tree, hrefs)

    expect(hrefs).toEqual([
      ['A', 'file:///home/user/repo/README.md'],
      ['B', '/home/user/repo/README.md'],
      ['C', 'file:///C:/repo/README.md#L10'],
      ['D', undefined],
      ['E', undefined],
      ['F', 'file:///D:/docs/guide.md#L4'],
      ['G', '//host:80/share/file.md#L1'],
      ['H', 'file:///C:/repo/my%20notes.md#L10'],
      ['I', 'file:///C:/repo/100%25.md'],
      ['J', 'file:///C:/repo/c%23.md#L10']
    ])
  })
})
