import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_IPC_CHANNELS } from '../register-core-handlers/lazy-setup-ipc-handlers'
import { openLocalBrowserFile } from './open-local-browser-file'
import { inspectLinkedFile } from './linked-file-inspection'
import { registerShellHandlers } from './shell'
import type { ShellCorePort } from './shell-core-port'

const core: Pick<ShellCorePort, 'permitNetworkPaths'> = {
  permitNetworkPaths: async (paths) => paths.map(() => false)
}

const fullCore: ShellCorePort = {
  getOpenInApplications: () => undefined,
  permitNetworkPaths: async (paths) => paths.map(() => false),
  getSshTarget: async () => undefined,
  approveUncHost: async () => false
}

let directory = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-open-local-browser-file-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('openLocalBrowserFile', () => {
  it('opens real local HTML (with #/pc hash), SVG, and PDF files using real inspectLinkedFile', async () => {
    const htmlPath = join(directory, 'index.html')
    const svgPath = join(directory, 'diagram.svg')
    const pdfPath = join(directory, 'spec.pdf')
    writeFileSync(htmlPath, '<!doctype html><html><body>hi</body></html>')
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>')
    writeFileSync(pdfPath, '%PDF-1.7\n%test\n')

    const htmlHashUrl = `${pathToFileURL(htmlPath).toString()}#/pc`
    const svgUrl = pathToFileURL(svgPath).toString()
    const pdfUrl = pathToFileURL(pdfPath).toString()

    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    const deps = { openExternal, openPath, inspectFile: inspectLinkedFile }

    await expect(openLocalBrowserFile(core, htmlHashUrl, deps)).resolves.toBe(true)
    await expect(openLocalBrowserFile(core, svgUrl, deps)).resolves.toBe(true)
    await expect(openLocalBrowserFile(core, pdfUrl, deps)).resolves.toBe(true)

    expect(openExternal).toHaveBeenNthCalledWith(1, htmlHashUrl)
    expect(openExternal).toHaveBeenNthCalledWith(2, svgUrl)
    expect(openExternal).toHaveBeenNthCalledWith(3, pdfUrl)
    expect(openPath).not.toHaveBeenCalled()
  })

  it('falls back to openPath when openExternal rejects a file URL with #/pc hash', async () => {
    const htmlPath = join(directory, 'index.html')
    writeFileSync(htmlPath, '<!doctype html><html><body>hi</body></html>')
    const fileUrl = `${pathToFileURL(htmlPath).toString()}#/pc`

    const openExternal = vi.fn(async () => {
      throw new Error('Failed to open URL')
    })
    const openPath = vi.fn(async () => '')

    await expect(
      openLocalBrowserFile(core, fileUrl, {
        openExternal,
        openPath,
        inspectFile: inspectLinkedFile
      })
    ).resolves.toBe(true)
    expect(openExternal).toHaveBeenCalledWith(fileUrl)
    expect(openPath).toHaveBeenCalledWith(htmlPath)
  })

  it('rejects non-existent files, directories, disallowed extensions, and remote UNC hosts', async () => {
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    const deps = { openExternal, openPath, inspectFile: inspectLinkedFile }

    const missingUrl = pathToFileURL(join(directory, 'missing.html')).toString()
    await expect(openLocalBrowserFile(core, missingUrl, deps)).resolves.toBe(false)

    const dirNamedHtml = join(directory, 'folder.html')
    mkdirSync(dirNamedHtml)
    await expect(
      openLocalBrowserFile(core, pathToFileURL(dirNamedHtml).toString(), deps)
    ).resolves.toBe(false)

    const exePath = join(directory, 'app.exe')
    writeFileSync(exePath, Buffer.from([0x4d, 0x5a, 0x90, 0x00]))
    await expect(openLocalBrowserFile(core, pathToFileURL(exePath).toString(), deps)).resolves.toBe(
      false
    )

    const batPath = join(directory, 'run.bat')
    writeFileSync(batPath, '@echo off\r\n')
    await expect(openLocalBrowserFile(core, pathToFileURL(batPath).toString(), deps)).resolves.toBe(
      false
    )

    await expect(
      openLocalBrowserFile(core, 'file://remote-server/share/index.html', deps)
    ).resolves.toBe(false)

    expect(openExternal).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('rejects executables, scripts, and archives disguised as .html using real inspectLinkedFile', async () => {
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    const deps = { openExternal, openPath, inspectFile: inspectLinkedFile }

    const samples: [string, Buffer | string][] = [
      ['pe-fake.html', Buffer.from([0x4d, 0x5a, 0x90, 0x00])],
      ['elf-fake.html', Buffer.from([0x7f, 0x45, 0x4c, 0x46])],
      ['shebang-fake.html', '#!/bin/sh\necho pwned\n'],
      ['zip-fake.html', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])]
    ]

    for (const [name, content] of samples) {
      const filePath = join(directory, name)
      writeFileSync(filePath, content)
      await expect(
        openLocalBrowserFile(core, pathToFileURL(filePath).toString(), deps)
      ).resolves.toBe(false)
    }

    expect(openExternal).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('rejects symlinks whose target has a disallowed extension', async () => {
    const targetExe = join(directory, 'payload.exe')
    const linkHtml = join(directory, 'innocent.html')
    writeFileSync(targetExe, Buffer.from([0x4d, 0x5a, 0x90, 0x00]))
    try {
      symlinkSync(targetExe, linkHtml)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        return
      }
      throw error
    }

    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    await expect(
      openLocalBrowserFile(core, pathToFileURL(linkHtml).toString(), {
        openExternal,
        openPath,
        inspectFile: inspectLinkedFile
      })
    ).resolves.toBe(false)
    expect(openExternal).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('registers shell:openLocalBrowserFile in SHELL_IPC_CHANNELS matching registerShellHandlers', () => {
    const registered: string[] = []
    registerShellHandlers(fullCore, async () => [], {
      handle: (channel) => {
        registered.push(channel)
      }
    })
    expect(SHELL_IPC_CHANNELS).toContain('shell:openLocalBrowserFile')
    for (const channel of registered) {
      expect(SHELL_IPC_CHANNELS).toContain(channel)
    }
  })
})
