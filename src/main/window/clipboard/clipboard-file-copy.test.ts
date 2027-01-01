import { expect, it, vi } from 'vitest'
import { pathToFileURL } from 'node:url'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { writeFileToClipboard, type ClipboardFileDeps } from './clipboard-file-copy'

const okProcess = (): ProcessResult => ({
  code: 0,
  signal: null,
  stdout: '',
  stderr: '',
  timedOut: false
})

function clipboardDeps(
  overrides: Partial<ClipboardFileDeps> & { runProcess?: ReturnType<typeof vi.fn> }
): ClipboardFileDeps & { runProcess: ReturnType<typeof vi.fn> } {
  return {
    platform: 'linux',
    resolveFilePath: async (path) => ({ ok: true, path }),
    writeBuffer: vi.fn(),
    runProcess: vi.fn(async () => okProcess()),
    ...overrides
  } as ClipboardFileDeps & { runProcess: ReturnType<typeof vi.fn> }
}

it('rejects relative paths before touching the clipboard', async () => {
  const deps = clipboardDeps({})
  await expect(writeFileToClipboard('relative/a.txt', deps)).resolves.toEqual({
    ok: false,
    reason: 'invalid-path'
  })
  expect(deps.runProcess).not.toHaveBeenCalled()
})

it('publishes a public.file-url on macOS', async () => {
  const writeBuffer = vi.fn()
  const deps = clipboardDeps({ platform: 'darwin', writeBuffer })

  const filePath = '/Users/me/a b.txt'
  await expect(writeFileToClipboard(filePath, deps)).resolves.toEqual({ ok: true })
  expect(writeBuffer).toHaveBeenCalledWith(
    'public.file-url',
    Buffer.from(pathToFileURL(filePath).href)
  )
})

it('publishes CF_HDROP and FileNameW on Windows so Orca can read its own copy back', async () => {
  const windowsPath = 'C:\\work\\a.txt'
  const deps = clipboardDeps({
    platform: 'win32',
    resolveFilePath: async () => ({ ok: true, path: windowsPath })
  })

  // Input only needs to be absolute on the host; the resolved Windows path is what reaches the helper.
  await expect(writeFileToClipboard('/work/a.txt', deps)).resolves.toEqual({ ok: true })
  const spec = deps.runProcess.mock.calls[0][0] as ProcessSpec
  const args = spec.args ?? []
  const script = args.join(' ')
  expect(args).toContain('-Sta')
  expect(script).toContain("SetData('FileDrop', $true, [string[]]@($path)")
  expect(script).toContain("SetData('FileNameW', $false, [string[]]@($path)")
  expect(script).not.toContain('GetBytes')
  expect(script).toContain('SetDataObject')
  expect(spec.env?.ORCA_CLIPBOARD_FILE).toBe(windowsPath)
})

it('writes a text/uri-list payload on KDE', async () => {
  const deps = clipboardDeps({ platform: 'linux', desktop: 'KDE' })

  await expect(writeFileToClipboard('/home/me/a b.txt', deps)).resolves.toEqual({ ok: true })
  const spec = deps.runProcess.mock.calls[0][0] as ProcessSpec
  expect(spec.args).toEqual(['--type', 'text/uri-list'])
  expect(spec.input).toBe(`${pathToFileURL('/home/me/a b.txt').href}\r\n`)
})

it('writes a copied-files payload on GNOME-family desktops', async () => {
  const deps = clipboardDeps({ platform: 'linux', desktop: 'GNOME' })

  await expect(writeFileToClipboard('/home/me/a b.txt', deps)).resolves.toEqual({ ok: true })
  const spec = deps.runProcess.mock.calls[0][0] as ProcessSpec
  expect(spec.args).toEqual(['--type', 'x-special/gnome-copied-files'])
  expect(spec.input).toBe(`copy\n${pathToFileURL('/home/me/a b.txt').href}`)
})

it('reports a failed clipboard helper', async () => {
  const deps = clipboardDeps({
    platform: 'win32',
    resolveFilePath: async () => ({ ok: true, path: 'C:\\work\\a.txt' }),
    runProcess: vi.fn(async () => ({ ...okProcess(), code: 1 }))
  })

  await expect(writeFileToClipboard('/work/a.txt', deps)).resolves.toEqual({
    ok: false,
    reason: 'clipboard-command-failed'
  })
})
