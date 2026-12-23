import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { routeMarkdownHref } from '../../components/markdown/links/markdown-href-routing'
import { splitFilePathLineSuffix } from '../../components/markdown/links/markdown-file-path-detection'
import { classifyRichMarkdownEditorLink } from '../../components/rich-markdown/use-mobile-rich-markdown-editor-controller'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import {
  normalizeMobileFilePreviewRouteParams,
  type MobileFilePreviewRouteParams
} from '../preview/mobile-file-preview-route'
import { previewSourceFromRoute } from '../preview/mobile-file-preview-source'
import {
  buildMobileMarkdownHostPathRequest,
  parentDirectoryOfAbsolutePath,
  resolveMobileMarkdownHostFileLink
} from './mobile-markdown-host-file-link'

const worktreeParams: MobileFilePreviewRouteParams = {
  hostId: 'host-a',
  worktreeId: 'wt-docs',
  worktreeName: 'Docs',
  source: 'worktree',
  relativePath: 'docs/sub/index.md'
}

function readPathTextParam(params: unknown): string {
  return typeof params === 'object' &&
    params !== null &&
    'pathText' in params &&
    typeof params.pathText === 'string'
    ? params.pathText
    : ''
}

describe('Mobile Markdown host file link path normalization', () => {
  it.each([
    ['/home/user/docs/index.md', '/home/user/docs'],
    ['/index.md', '/'],
    ['C:\\Users\\user\\docs\\index.md', 'C:\\Users\\user\\docs'],
    ['C:/Users/user/docs/index.md', 'C:/Users/user/docs'],
    ['C:\\index.md', 'C:\\'],
    ['\\\\server\\share\\docs\\index.md', '\\\\server\\share\\docs'],
    ['\\\\server\\share\\index.md', '\\\\server\\share'],
    ['//server/share/docs/index.md', '//server/share/docs']
  ])('computes cross-platform parent directory for %s', (input, expected) => {
    expect(parentDirectoryOfAbsolutePath(input)).toBe(expected)
  })

  it('normalizes cross-workspace parent traversals from document folder and rejects NUL bytes', () => {
    expect(
      buildMobileMarkdownHostPathRequest(
        worktreeParams,
        splitFilePathLineSuffix('../../../repo-a/README.md:14:2')
      )
    ).toEqual({
      requestPath: '../repo-a/README.md',
      line: 14,
      column: 2
    })
    expect(
      buildMobileMarkdownHostPathRequest(
        {
          source: 'terminalArtifact',
          absolutePath: '/home/user/docs/index.md'
        },
        splitFilePathLineSuffix('./sibling.md:7')
      )
    ).toEqual({
      requestPath: './sibling.md',
      cwd: '/home/user/docs',
      line: 7,
      column: null
    })
    expect(
      buildMobileMarkdownHostPathRequest(
        worktreeParams,
        splitFilePathLineSuffix('/home/user/a\0b.md')
      )
    ).toBeNull()
  })

  it('resolves relative links in chat attachments against the workspace root without attachment-store cwd', () => {
    const attachmentParams = {
      source: 'chatAttachment' as const,
      absolutePath: '/home/user/.orca/agent-session-attachments/upload-1/notes.md'
    }
    expect(
      buildMobileMarkdownHostPathRequest(
        attachmentParams,
        splitFilePathLineSuffix('./src/app.ts:12:3')
      )
    ).toEqual({
      requestPath: 'src/app.ts',
      line: 12,
      column: 3
    })
    expect(
      buildMobileMarkdownHostPathRequest(
        attachmentParams,
        splitFilePathLineSuffix('../sibling/doc.md')
      )
    ).toEqual({
      requestPath: '../sibling/doc.md',
      line: null,
      column: null
    })
    expect(
      buildMobileMarkdownHostPathRequest(attachmentParams, splitFilePathLineSuffix('.'))
    ).toBeNull()
    expect(
      buildMobileMarkdownHostPathRequest(attachmentParams, splitFilePathLineSuffix('./'))
    ).toBeNull()
    expect(
      buildMobileMarkdownHostPathRequest(attachmentParams, splitFilePathLineSuffix('src/a\0b.ts'))
    ).toBeNull()
  })

  it('preserves explicit relativity when normalization exposes host-special syntax and keeps genuine tilde links', () => {
    const attachmentParams = {
      source: 'chatAttachment' as const,
      absolutePath: '/home/user/.orca/agent-session-attachments/upload-1/notes.md'
    }
    expect(
      buildMobileMarkdownHostPathRequest(
        attachmentParams,
        splitFilePathLineSuffix('./~/notes.md:4')
      )
    ).toEqual({
      requestPath: './~/notes.md',
      line: 4,
      column: null
    })
    expect(
      buildMobileMarkdownHostPathRequest(
        worktreeParams,
        splitFilePathLineSuffix('../../~/notes.md')
      )
    ).toEqual({
      requestPath: './~/notes.md',
      line: null,
      column: null
    })
    expect(
      buildMobileMarkdownHostPathRequest(attachmentParams, splitFilePathLineSuffix('./C:/notes.md'))
    ).toEqual({
      requestPath: './C:/notes.md',
      line: null,
      column: null
    })
    expect(
      buildMobileMarkdownHostPathRequest(attachmentParams, splitFilePathLineSuffix('~/notes.md'))
    ).toEqual({
      requestPath: '~/notes.md',
      line: null,
      column: null
    })
  })

  it('rejects drive-qualified relative links in chat attachments before normalization', () => {
    const attachmentParams = {
      source: 'chatAttachment' as const,
      absolutePath: '/home/user/.orca/agent-session-attachments/upload-1/notes.md'
    }
    expect(
      buildMobileMarkdownHostPathRequest(
        attachmentParams,
        splitFilePathLineSuffix('C:docs/../private.md')
      )
    ).toBeNull()
    expect(
      buildMobileMarkdownHostPathRequest(
        attachmentParams,
        splitFilePathLineSuffix('C:private.md:8')
      )
    ).toBeNull()
    expect(
      buildMobileMarkdownHostPathRequest(
        attachmentParams,
        splitFilePathLineSuffix('C:/docs/notes.md')
      )
    ).toEqual({
      requestPath: 'C:/docs/notes.md',
      line: null,
      column: null
    })
  })
})

describe('Mobile Markdown host file link resolution', () => {
  it('routes file:// and absolute paths to sibling workspaces and fresh host grants without reusing source grants', async () => {
    const requests: { method: string; params: unknown }[] = []
    const client: MobileFilePreviewRpcSender = {
      sendRequest: async (method, params): Promise<RpcResponse> => {
        requests.push({ method, params: params ?? {} })
        const pathText = readPathTextParam(params)
        if (pathText === '/home/user/orca/workspaces/repo-a/docs/README.md') {
          return {
            id: 'req-1',
            ok: true,
            result: {
              worktree: 'wt-repo-a',
              relativePath: 'docs/README.md',
              absolutePath: pathText,
              exists: true,
              isDirectory: false,
              openTarget: {
                kind: 'worktree-file',
                provider: 'local',
                relativePath: 'docs/README.md',
                absolutePath: pathText
              }
            }
          }
        }
        return {
          id: 'req-2',
          ok: true,
          result: {
            worktree: 'wt-docs',
            relativePath: null,
            absolutePath: '/home/user/notes/report.md',
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'absolute-file',
              absolutePath: '/home/user/notes/report.md',
              grantId: 'grant-fresh-2'
            }
          }
        }
      }
    }

    const fileUriRoute = routeMarkdownHref(
      'file:///home/user/orca/workspaces/repo-a/docs/README.md#L22'
    )
    expect(fileUriRoute).toEqual({
      kind: 'file',
      pathText: 'file:///home/user/orca/workspaces/repo-a/docs/README.md#L22'
    })
    if (fileUriRoute.kind !== 'file') {
      throw new Error('Expected file route')
    }

    const siblingResult = await resolveMobileMarkdownHostFileLink(
      client,
      worktreeParams,
      splitFilePathLineSuffix(fileUriRoute.pathText)
    )
    expect(siblingResult).toEqual({
      ok: true,
      href: {
        pathname: '/h/[hostId]/files/preview/[worktreeId]',
        params: {
          hostId: 'host-a',
          worktreeId: 'wt-repo-a',
          source: 'worktree',
          relativePath: 'docs/README.md',
          name: 'README.md',
          line: '22'
        }
      }
    })

    const artifactResult = await resolveMobileMarkdownHostFileLink(
      client,
      {
        hostId: 'host-a',
        worktreeId: 'wt-docs',
        source: 'terminalArtifact',
        absolutePath: '/home/user/notes/index.md',
        grantId: 'grant-source-1'
      },
      splitFilePathLineSuffix('./report.md')
    )
    expect(artifactResult).toEqual({
      ok: true,
      href: {
        pathname: '/h/[hostId]/files/preview/[worktreeId]',
        params: {
          hostId: 'host-a',
          worktreeId: 'wt-docs',
          source: 'terminalArtifact',
          absolutePath: '/home/user/notes/report.md',
          grantId: 'grant-fresh-2',
          pathText: './report.md',
          cwd: '/home/user/notes',
          name: 'report.md'
        }
      }
    })
    expect(requests).toEqual([
      {
        method: 'files.resolveTerminalPath',
        params: {
          worktree: 'id:wt-docs',
          pathText: '/home/user/orca/workspaces/repo-a/docs/README.md',
          crossWorkspace: true
        }
      },
      {
        method: 'files.resolveTerminalPath',
        params: {
          worktree: 'id:wt-docs',
          pathText: './report.md',
          cwd: '/home/user/notes',
          crossWorkspace: true
        }
      }
    ])
  })

  it('reports missing files and directories clearly instead of falling back', async () => {
    const client: MobileFilePreviewRpcSender = {
      sendRequest: async (_method, params): Promise<RpcResponse> => {
        const pathText = readPathTextParam(params)
        return {
          id: 'req-3',
          ok: true,
          result: {
            worktree: 'wt-docs',
            relativePath: null,
            absolutePath: pathText,
            exists: pathText.endsWith('/dir'),
            isDirectory: pathText.endsWith('/dir')
          }
        }
      }
    }

    expect(
      await resolveMobileMarkdownHostFileLink(
        client,
        worktreeParams,
        splitFilePathLineSuffix('/home/user/missing.md')
      )
    ).toEqual({
      ok: false,
      kind: 'not-found',
      message: 'File not found on host: /home/user/missing.md'
    })
    expect(
      await resolveMobileMarkdownHostFileLink(
        client,
        worktreeParams,
        splitFilePathLineSuffix('/home/user/dir')
      )
    ).toEqual({
      ok: false,
      kind: 'directory',
      message: 'Cannot open directory: /home/user/dir'
    })
  })

  it('rejects malformed host replies without throwing and preserves readOnly grant authority', async () => {
    for (const badResult of [
      null,
      { worktree: 123, exists: true, isDirectory: false, relativePath: 'a.md' },
      { worktree: 'wt-docs', exists: true, isDirectory: 'no', relativePath: 'a.md' },
      {
        worktree: 'wt-docs',
        exists: true,
        isDirectory: false,
        openTarget: null,
        relativePath: 'a.md'
      },
      { worktree: 'wt-docs', exists: true, isDirectory: false, openTarget: { kind: 'unknown' } },
      {
        worktree: 'wt-docs',
        exists: true,
        isDirectory: false,
        openTarget: {
          kind: 'absolute-file',
          absolutePath: '/home/user/a.md',
          grantId: 'g-1',
          readOnly: 'true'
        }
      }
    ]) {
      const malformedClient: MobileFilePreviewRpcSender = {
        sendRequest: async (): Promise<RpcResponse> => ({
          id: 'req-bad',
          ok: true,
          result: badResult
        })
      }
      expect(
        await resolveMobileMarkdownHostFileLink(
          malformedClient,
          worktreeParams,
          splitFilePathLineSuffix('/home/user/a.md')
        )
      ).toEqual({
        ok: false,
        kind: 'error',
        message: "Couldn't open /home/user/a.md"
      })
    }

    const readOnlyClient: MobileFilePreviewRpcSender = {
      sendRequest: async (): Promise<RpcResponse> => ({
        id: 'req-ro',
        ok: true,
        result: {
          worktree: 'wt-docs',
          relativePath: null,
          absolutePath: '/home/user/notes/ro.md',
          exists: true,
          isDirectory: false,
          openTarget: {
            kind: 'absolute-file',
            absolutePath: '/home/user/notes/ro.md',
            grantId: 'grant-ro',
            readOnly: true
          }
        }
      })
    }
    const result = await resolveMobileMarkdownHostFileLink(
      readOnlyClient,
      worktreeParams,
      splitFilePathLineSuffix('/home/user/notes/ro.md')
    )
    expect(result.ok).toBe(true)
    if (!result.ok) {
      throw new Error('Expected ok result')
    }
    const normalized = normalizeMobileFilePreviewRouteParams(result.href.params, (_k, fb) => fb)
    expect(normalized.ok).toBe(true)
    if (!normalized.ok) {
      throw new Error('Expected normalized params')
    }
    expect(previewSourceFromRoute(normalized.params)).toMatchObject({
      source: 'terminalArtifact',
      absolutePath: '/home/user/notes/ro.md',
      grantId: 'grant-ro',
      readOnly: true
    })
  })
})

describe('Mobile rich markdown editor link classification security boundary', () => {
  it('routes file:// and host paths to file opener, web links externally, and blocks unsafe schemes', () => {
    expect(
      classifyRichMarkdownEditorLink('file:///home/user/orca/workspaces/repo-a/docs/README.md#L10')
    ).toEqual({
      kind: 'file',
      pathText: 'file:///home/user/orca/workspaces/repo-a/docs/README.md#L10'
    })
    expect(classifyRichMarkdownEditorLink('/home/user/orca/workspaces/repo-a/README.md')).toEqual({
      kind: 'file',
      pathText: '/home/user/orca/workspaces/repo-a/README.md'
    })
    expect(classifyRichMarkdownEditorLink('https://example.com/docs')).toEqual({
      kind: 'external',
      url: 'https://example.com/docs'
    })
    expect(classifyRichMarkdownEditorLink('javascript:alert(1)')).toEqual({ kind: 'none' })
    expect(classifyRichMarkdownEditorLink('data:text/html,<script>alert(1)</script>')).toEqual({
      kind: 'none'
    })
  })
})
