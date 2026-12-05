import { describe, expect, it, vi, beforeEach } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { HostFileRefusal } from '@/components/terminal-pane/host-files/host-file-refusal'
import type * as TerminalHostWorkspaceFileModule from '@/components/terminal-pane/host-files/terminal-host-workspace-file'

const resolveHostWorkspaceFileMock = vi.fn()
const statRuntimePathMock = vi.fn()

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

import { resolveRemoteMarkdownFileLink } from './markdown-remote-file-link'
import {
  MARKDOWN_REHYPE_NORMALIZATION_PLUGINS,
  MARKDOWN_REMARK_PLUGINS
} from '../../markdown-preview/render-tree/markdown-preview-plugins'
import { markdownPreviewUrlTransform } from '../../markdown-preview/links/markdown-preview-url-transform'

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

describe('resolveRemoteMarkdownFileLink', () => {
  beforeEach(() => {
    resolveHostWorkspaceFileMock.mockReset()
    statRuntimePathMock.mockReset()
  })

  it('resolves paired runtime sibling-workspace and granted files with hostFileOnly enforced', async () => {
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
  it('preserves file://, POSIX, and Windows drive paths while stripping unsafe schemes', () => {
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
      ['G', '//host:80/share/file.md#L1']
    ])
  })
})
