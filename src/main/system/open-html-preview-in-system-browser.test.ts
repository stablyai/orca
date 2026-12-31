import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INERT_HTML_FRAME_HEAD } from '#shared/markdown/inert-html-frame-head'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => tmpdir()),
    getApplicationInfoForProtocol: vi.fn(),
    once: vi.fn()
  },
  shell: {
    openExternal: vi.fn(),
    openPath: vi.fn()
  }
}))

import {
  MAX_HTML_PREVIEW_BYTES,
  openHtmlPreviewInSystemBrowser
} from './open-html-preview-in-system-browser'

const tempRoots: string[] = []

async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-html-preview-test-'))
  tempRoots.push(root)
  return root
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()
    if (root) {
      await rm(root, { recursive: true, force: true })
    }
  }
})

describe('openHtmlPreviewInSystemBrowser', () => {
  it('writes an inert CSP-protected preview.html inside an isolated directory', async () => {
    const root = await createTempRoot()
    let openedPath = ''
    const result = await openHtmlPreviewInSystemBrowser('<html><body><h1>Hi</h1></body></html>', {
      getTempRoot: () => root,
      openFileInBrowser: async (filePath) => {
        openedPath = filePath
        return true
      }
    })

    expect(result).toBe(true)
    expect(openedPath.endsWith('preview.html')).toBe(true)
    const dir = dirname(openedPath)
    expect(dirname(dir)).toBe(root)
    expect(await readdir(dir)).toEqual(['preview.html'])

    const written = await readFile(openedPath, 'utf8')
    expect(written.startsWith(INERT_HTML_FRAME_HEAD)).toBe(true)
    expect(written).toContain('<h1>Hi</h1>')
  })

  it('does not double-prepend the inert CSP header when already present', async () => {
    const root = await createTempRoot()
    let openedPath = ''
    const preWrapped = `${INERT_HTML_FRAME_HEAD}<html><body>ok</body></html>`
    const result = await openHtmlPreviewInSystemBrowser(preWrapped, {
      getTempRoot: () => root,
      openFileInBrowser: async (filePath) => {
        openedPath = filePath
        return true
      }
    })

    expect(result).toBe(true)
    expect(await readFile(openedPath, 'utf8')).toBe(preWrapped)
  })

  it('rejects empty, non-string, and oversized payloads before creating files', async () => {
    const root = await createTempRoot()
    const openFileInBrowser = vi.fn(async () => true)
    const deps = { getTempRoot: () => root, openFileInBrowser }

    await expect(openHtmlPreviewInSystemBrowser('', deps)).resolves.toBe(false)
    await expect(openHtmlPreviewInSystemBrowser('   ', deps)).resolves.toBe(false)
    await expect(openHtmlPreviewInSystemBrowser(null, deps)).resolves.toBe(false)
    await expect(
      openHtmlPreviewInSystemBrowser('a'.repeat(MAX_HTML_PREVIEW_BYTES + 1), deps)
    ).resolves.toBe(false)

    expect(openFileInBrowser).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('cleans up the temp preview directory when opening the browser fails', async () => {
    const root = await createTempRoot()
    let attemptedDir = ''
    const result = await openHtmlPreviewInSystemBrowser('<html><body>fail</body></html>', {
      getTempRoot: () => root,
      openFileInBrowser: async (filePath) => {
        attemptedDir = dirname(filePath)
        return false
      }
    })

    expect(result).toBe(false)
    expect(attemptedDir).not.toBe('')
    await expect(stat(attemptedDir)).rejects.toThrow()
    expect(await readdir(root)).toEqual([])
  })
})
