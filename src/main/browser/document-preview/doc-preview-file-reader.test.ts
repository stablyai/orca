import type { IpcMainInvokeEvent } from 'electron'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readAuthorizedDocPreviewFile,
  readAuthorizedDocPreviewFileChunk
} from '../../../shared/document-preview/doc-preview-file-access'
import { DOC_PREVIEW_MINT_GRANT_CHANNEL } from '../../../shared/document-preview/doc-preview-scheme'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'

vi.mock('../../ipc/browser/browser-renderer-trust', () => ({
  isTrustedBrowserRenderer: () => true
}))

vi.mock('../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: () => null
  }
}))

import {
  registerDocPreviewGrantHandlers,
  type DocPreviewGrantRequest
} from '../../ipc/doc-preview-grant-ipc'
import { readDocPreviewFile } from './doc-preview-file-reader'
import { mintDocPreviewGrant, revokeAllDocPreviewGrants } from './doc-preview-grant-registry'
import { setDocPreviewLocalRuntime } from './doc-preview-local-runtime'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  setDocPreviewLocalRuntime(null)
  revokeAllDocPreviewGrants()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function wireLocalRuntime(botFolder: string): void {
  setDocPreviewLocalRuntime({
    readDocPreviewFile: (
      _worktreeSelector,
      relativePath,
      entryRelativePath,
      implicitRootRelativePath,
      authorizedRootRelativePaths
    ) =>
      readAuthorizedDocPreviewFile({
        boundaryPath: botFolder,
        entryPath: join(botFolder, entryRelativePath),
        implicitRootPath:
          implicitRootRelativePath === null ? null : join(botFolder, implicitRootRelativePath),
        authorizedRootPaths: authorizedRootRelativePaths.map((root) => join(botFolder, root)),
        targetPath: join(botFolder, relativePath),
        maxTextBytes: 512 * 1024,
        maxBinaryBytes: 512 * 1024
      }),
    readDocPreviewChunk: (
      _worktreeSelector,
      relativePath,
      entryRelativePath,
      implicitRootRelativePath,
      authorizedRootRelativePaths,
      offset,
      length,
      media
    ) =>
      readAuthorizedDocPreviewFileChunk(
        {
          boundaryPath: botFolder,
          entryPath: join(botFolder, entryRelativePath),
          implicitRootPath:
            implicitRootRelativePath === null ? null : join(botFolder, implicitRootRelativePath),
          authorizedRootPaths: authorizedRootRelativePaths.map((root) => join(botFolder, root)),
          targetPath: join(botFolder, relativePath),
          media
        },
        offset,
        length
      )
  })
}

describe('local document preview boundary', () => {
  it('serves entry and subfolder sibling while refusing traversal, unauthorized parent files, and unready runtime', async () => {
    const base = makeTempDir('orca-doc-preview-local-')
    const botFolder = join(base, 'bot-folder')
    const subDir = join(botFolder, 'report')
    const outsideDir = join(base, 'outside')
    mkdirSync(subDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    writeFileSync(join(subDir, 'index.html'), '<h1>Live Report</h1>')
    writeFileSync(join(subDir, 'style.css'), 'body { color: #111; }')
    writeFileSync(join(botFolder, 'parent-secret.txt'), 'parent-only')
    writeFileSync(join(outsideDir, 'outside.txt'), 'outside-secret')

    wireLocalRuntime(botFolder)

    const grant = mintDocPreviewGrant({
      owner: {
        kind: 'runtime',
        environmentId: null,
        worktreeSelector: 'folder:bot-1',
        worktreeRoot: botFolder
      },
      requestBase: botFolder,
      root: subDir,
      entryRelativePath: 'report/index.html',
      browserPageId: 'page-1'
    })

    const entry = await readDocPreviewFile(grant, 'report/index.html')
    expect(entry.ok).toBe(true)
    if (entry.ok && 'bytes' in entry) {
      expect(entry.contentType).toBe('text/html; charset=utf-8')
      expect(entry.bytes.toString('utf8')).toBe('<h1>Live Report</h1>')
    }

    const sibling = await readDocPreviewFile(grant, 'report/style.css')
    expect(sibling.ok).toBe(true)
    if (sibling.ok && 'bytes' in sibling) {
      expect(sibling.contentType).toBe('text/css; charset=utf-8')
      expect(sibling.bytes.toString('utf8')).toBe('body { color: #111; }')
    }

    const traversal = await readDocPreviewFile(grant, '../outside/outside.txt')
    expect(traversal).toMatchObject({ ok: false, status: 404, reason: 'unreadable' })

    const parentFile = await readDocPreviewFile(grant, 'parent-secret.txt')
    expect(parentFile).toMatchObject({ ok: false, status: 403, reason: 'authorization-required' })

    // Failure at the new boundary: unready local runtime fails closed (unreadable, never file://).
    setDocPreviewLocalRuntime(null)
    const unready = await readDocPreviewFile(grant, 'report/index.html')
    expect(unready).toMatchObject({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: 'Local document preview runtime is not ready.'
    })
  })

  it.skipIf(process.platform === 'win32')(
    'refuses a symlink inside the bot folder that points outside it',
    async () => {
      const base = makeTempDir('orca-doc-preview-symlink-')
      const botFolder = join(base, 'bot-folder')
      const subDir = join(botFolder, 'report')
      const outsideDir = join(base, 'outside')
      mkdirSync(subDir, { recursive: true })
      mkdirSync(outsideDir, { recursive: true })

      writeFileSync(join(subDir, 'index.html'), '<h1>Live Report</h1>')
      const outsideFile = join(outsideDir, 'outside.txt')
      writeFileSync(outsideFile, 'outside-secret')
      symlinkSync(outsideFile, join(subDir, 'escape.txt'))

      wireLocalRuntime(botFolder)

      const grant = mintDocPreviewGrant({
        owner: {
          kind: 'runtime',
          environmentId: null,
          worktreeSelector: 'folder:bot-1',
          worktreeRoot: botFolder
        },
        requestBase: botFolder,
        root: subDir,
        entryRelativePath: 'report/index.html',
        browserPageId: 'page-symlink-1'
      })

      const symlinkEscape = await readDocPreviewFile(grant, 'report/escape.txt')
      expect(symlinkEscape).toMatchObject({ ok: false, status: 404, reason: 'unreadable' })
    }
  )

  it('rejects local grants that request terminal-artifact file access over IPC', () => {
    const handlers = new Map<string, IpcHandleListener>()
    const registrar: IpcHandleRegistrar = {
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
    registerDocPreviewGrantHandlers(registrar)
    const mintHandler = handlers.get(DOC_PREVIEW_MINT_GRANT_CHANNEL)
    expect(mintHandler).toBeTypeOf('function')

    const baseRequest: DocPreviewGrantRequest = {
      owner: {
        kind: 'runtime',
        environmentId: null,
        worktreeSelector: 'folder:bot-1',
        worktreeRoot: '/tmp/bot-folder'
      },
      requestBase: '/tmp/bot-folder',
      root: '/tmp/bot-folder/report',
      entryRelativePath: 'report/index.html',
      browserPageId: 'page-local-1'
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mock IPC event only needs a sender object for the mocked trust check.
    const fakeEvent = { sender: {} } as IpcMainInvokeEvent
    const minted = mintHandler!(fakeEvent, baseRequest)
    expect(minted).toMatchObject({
      grantId: expect.any(String),
      url: expect.stringMatching(/^orca-preview:\/\/.+\/report\/index\.html$/)
    })

    const terminalArtifactRequest: DocPreviewGrantRequest = {
      ...baseRequest,
      owner: {
        ...baseRequest.owner,
        fileAccess: 'terminal-artifact'
      },
      browserPageId: 'page-local-2'
    }
    expect(() => mintHandler!(fakeEvent, terminalArtifactRequest)).toThrow(
      'Invalid document preview grant request'
    )
  })
})
