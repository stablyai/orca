import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { lstat, type readlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHELL_IPC_CHANNELS } from '../register-core-handlers/lazy-setup-ipc-handlers'
import { openLocalBrowserFile } from './open-local-browser-file'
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
  // Canonicalize tmpdir (e.g. macOS /var -> /private/var) so fixture paths match resolved canonical paths.
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'orca-open-local-browser-file-')))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('openLocalBrowserFile', () => {
  it('opens real local HTML (with #/pc hash), SVG, and PDF files', async () => {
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
    const deps = { openExternal, openPath }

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

    await expect(openLocalBrowserFile(core, fileUrl, { openExternal, openPath })).resolves.toBe(
      true
    )
    expect(openExternal).toHaveBeenCalledWith(fileUrl)
    expect(openPath).toHaveBeenCalledWith(htmlPath)
  })

  it('rejects non-existent files, directories, disallowed extensions, and remote UNC hosts', async () => {
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    const deps = { openExternal, openPath }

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

  it('rejects executables, scripts, and archives disguised as .html', async () => {
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    const deps = { openExternal, openPath }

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

  it('blocks symlinks targeting UNC shares before any stat or open touches the network share', async () => {
    const pagePath = join(directory, 'page.html')
    const uncTarget = '\\\\unapproved-host\\share\\page.html'
    const lstatCalls: string[] = []
    const openFile = vi.fn()
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')

    const mockLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      lstatCalls.push(pathStr)
      if (pathStr === pagePath) {
        return { isSymbolicLink: () => true } as Awaited<ReturnType<typeof lstat>>
      }
      return { isSymbolicLink: () => false } as Awaited<ReturnType<typeof lstat>>
    }) as unknown as typeof lstat

    const mockReadlink = vi.fn(async () => uncTarget) as unknown as typeof readlink

    await expect(
      openLocalBrowserFile(core, pathToFileURL(pagePath).toString(), {
        lstat: mockLstat,
        readlink: mockReadlink,
        openFile,
        openExternal,
        openPath
      })
    ).resolves.toBe(false)

    expect(lstatCalls.some((p) => p.includes('unapproved-host'))).toBe(false)
    expect(openFile).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('expands symlinks before applying .. segments (POSIX semantics)', async () => {
    const baseDir = join(directory, 'base')
    const otherDir = join(directory, 'other')
    const otherChildDir = join(otherDir, 'child')
    mkdirSync(baseDir)
    mkdirSync(otherChildDir, { recursive: true })

    const basePagePath = join(baseDir, 'page.html')
    const otherPagePath = join(otherDir, 'page.html')
    writeFileSync(basePagePath, '<!doctype html><html><body>wrong-base</body></html>')
    writeFileSync(otherPagePath, '<!doctype html><html><body>right-other</body></html>')

    const linkHtmlPath = join(baseDir, 'link.html')
    const viaDirPath = join(baseDir, 'via')

    const mockLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      if (pathStr === linkHtmlPath || pathStr === viaDirPath) {
        return { isSymbolicLink: () => true } as Awaited<ReturnType<typeof lstat>>
      }
      return lstat(pathStr)
    }) as unknown as typeof lstat

    const mockReadlink = vi.fn(async (target: Parameters<typeof readlink>[0]) => {
      const pathStr = String(target)
      if (pathStr === linkHtmlPath) {
        return 'via/../page.html'
      }
      if (pathStr === viaDirPath) {
        return '../other/child'
      }
      throw new Error(`unexpected readlink: ${pathStr}`)
    }) as unknown as typeof readlink

    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')

    await expect(
      openLocalBrowserFile(core, pathToFileURL(linkHtmlPath).toString(), {
        lstat: mockLstat,
        readlink: mockReadlink,
        openExternal,
        openPath
      })
    ).resolves.toBe(true)

    expect(openExternal).toHaveBeenCalledWith(pathToFileURL(otherPagePath).toString())
    expect(openExternal).not.toHaveBeenCalledWith(pathToFileURL(basePagePath).toString())
    expect(openPath).not.toHaveBeenCalled()
  })

  it('preserves the link volume root for drive-less rooted symlink targets', async () => {
    const targetPath = join(directory, 'rooted-target.html')
    writeFileSync(targetPath, '<!doctype html><html><body>rooted</body></html>')
    const linkPath = join(directory, 'rooted-link.html')
    const { root } = parse(targetPath)
    const driveLessRootedTarget = `${sep}${targetPath.slice(root.length)}`

    const lstatCalls: string[] = []
    const mockLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      lstatCalls.push(pathStr)
      if (pathStr === linkPath) {
        return { isSymbolicLink: () => true } as Awaited<ReturnType<typeof lstat>>
      }
      return lstat(pathStr)
    }) as unknown as typeof lstat

    const mockReadlink = vi.fn(async () => driveLessRootedTarget) as unknown as typeof readlink
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')

    await expect(
      openLocalBrowserFile(core, pathToFileURL(linkPath).toString(), {
        lstat: mockLstat,
        readlink: mockReadlink,
        openExternal,
        openPath
      })
    ).resolves.toBe(true)

    expect(lstatCalls.every((p) => p.startsWith(root))).toBe(true)
    expect(openExternal).toHaveBeenCalledWith(pathToFileURL(targetPath).toString())
    expect(openPath).not.toHaveBeenCalled()
  })

  it('rejects non-regular files such as POSIX FIFOs before calling open', async () => {
    const fifoPath = join(directory, 'pipe.html')
    const openFile = vi.fn()
    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')

    const mockLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      if (pathStr === fifoPath) {
        return {
          isSymbolicLink: () => false,
          isFile: () => false,
          isDirectory: () => false
        } as Awaited<ReturnType<typeof lstat>>
      }
      return lstat(pathStr)
    }) as unknown as typeof lstat

    await expect(
      openLocalBrowserFile(core, pathToFileURL(fifoPath).toString(), {
        lstat: mockLstat,
        openFile,
        openExternal,
        openPath
      })
    ).resolves.toBe(false)

    expect(openFile).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('binds OS handoff to the canonical target and aborts if the file is swapped before openExternal or fallback openPath', async () => {
    const realHtmlPath = join(directory, 'real.html')
    const linkHtmlPath = join(directory, 'link.html')
    writeFileSync(realHtmlPath, '<!doctype html><html><body>safe</body></html>')

    // Case 1: symlink resolves to real.html -> OS receives canonical real.html URL, never link.html.
    const openExternalCanonical = vi.fn(async () => {})
    const openPathCanonical = vi.fn(async () => '')
    const symlinkLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      if (pathStr === linkHtmlPath) {
        return { isSymbolicLink: () => true } as Awaited<ReturnType<typeof lstat>>
      }
      return lstat(pathStr)
    }) as unknown as typeof lstat
    const symlinkReadlink = vi.fn(async () => realHtmlPath) as unknown as typeof readlink

    await expect(
      openLocalBrowserFile(core, `${pathToFileURL(linkHtmlPath).toString()}?tab=1#/pc`, {
        lstat: symlinkLstat,
        readlink: symlinkReadlink,
        openExternal: openExternalCanonical,
        openPath: openPathCanonical
      })
    ).resolves.toBe(true)
    expect(openExternalCanonical).toHaveBeenCalledWith(
      `${pathToFileURL(realHtmlPath).toString()}?tab=1#/pc`
    )
    expect(openPathCanonical).not.toHaveBeenCalled()

    // Case 2: canonical file identity changes right before openExternal -> abort without opening.
    const realStats = await lstat(realHtmlPath)
    let identityChecks = 0
    const swapBeforeExternalLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      if (pathStr === realHtmlPath) {
        identityChecks += 1
        // 1st call: component walk, 2nd call: post-open identity, 3rd call: pre-openExternal check -> mutated inode.
        if (identityChecks >= 3) {
          return {
            isSymbolicLink: () => false,
            isFile: () => true,
            dev: realStats.dev,
            ino: realStats.ino + 999
          } as Awaited<ReturnType<typeof lstat>>
        }
      }
      return lstat(pathStr)
    }) as unknown as typeof lstat

    const openExternalBlocked = vi.fn(async () => {})
    const openPathBlocked = vi.fn(async () => '')
    await expect(
      openLocalBrowserFile(core, pathToFileURL(realHtmlPath).toString(), {
        lstat: swapBeforeExternalLstat,
        openExternal: openExternalBlocked,
        openPath: openPathBlocked
      })
    ).resolves.toBe(false)
    expect(openExternalBlocked).not.toHaveBeenCalled()
    expect(openPathBlocked).not.toHaveBeenCalled()

    // Case 3: openExternal fails and file is swapped before fallback openPath -> abort fallback.
    const swapTargetPath = join(directory, 'swap-fallback.html')
    writeFileSync(swapTargetPath, '<!doctype html><html><body>v1</body></html>')
    const swapStats = await lstat(swapTargetPath)
    let swapped = false
    const swapBeforeFallbackLstat = vi.fn(async (target: Parameters<typeof lstat>[0]) => {
      const pathStr = String(target)
      if (swapped && pathStr === swapTargetPath) {
        return {
          isSymbolicLink: () => false,
          isFile: () => true,
          dev: swapStats.dev,
          ino: swapStats.ino + 12345
        } as Awaited<ReturnType<typeof lstat>>
      }
      return lstat(pathStr)
    }) as unknown as typeof lstat

    const openExternalThrowsAfterSwap = vi.fn(async () => {
      swapped = true
      throw new Error('openExternal failed')
    })
    const openPathAfterSwap = vi.fn(async () => '')
    await expect(
      openLocalBrowserFile(core, pathToFileURL(swapTargetPath).toString(), {
        lstat: swapBeforeFallbackLstat,
        openExternal: openExternalThrowsAfterSwap,
        openPath: openPathAfterSwap
      })
    ).resolves.toBe(false)
    expect(openExternalThrowsAfterSwap).toHaveBeenCalledTimes(1)
    expect(openPathAfterSwap).not.toHaveBeenCalled()

    // Cleanup extra file
    unlinkSync(swapTargetPath)
  })

  it('rejects symlinks whose target has a disallowed extension', async (ctx) => {
    const targetExe = join(directory, 'payload.exe')
    const linkHtml = join(directory, 'innocent.html')
    writeFileSync(targetExe, Buffer.from([0x4d, 0x5a, 0x90, 0x00]))
    try {
      symlinkSync(targetExe, linkHtml)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        ctx.skip()
        return
      }
      throw error
    }

    const openExternal = vi.fn(async () => {})
    const openPath = vi.fn(async () => '')
    await expect(
      openLocalBrowserFile(core, pathToFileURL(linkHtml).toString(), {
        openExternal,
        openPath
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
    expect(registered).toContain('shell:openLocalBrowserFile')
    expect(SHELL_IPC_CHANNELS).toContain('shell:openLocalBrowserFile')
    for (const channel of registered) {
      expect(SHELL_IPC_CHANNELS).toContain(channel)
    }
  })
})
