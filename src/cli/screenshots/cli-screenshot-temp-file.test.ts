import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ComputerScreenshotData } from '#shared/computer/computer-use-runtime-types'
import { nativeChatScratchFolderFor } from '../../main/native-chat/conversation-files/native-chat-scratch-folder'
import { saveBrowserScreenshot } from '../browser/browser-format'
import { saveComputerCliScreenshot } from '../computer/computer-format'
import { isAbsoluteScreenshotProfile } from './cli-screenshot-temp-file'

vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof fs>()) }))

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

function capture(kind: 'browser' | 'computer') {
  const envelope = { id: randomUUID(), ok: true as const, _meta: { runtimeId: 'local' } }
  const screenshot: ComputerScreenshotData = {
    format: 'png',
    data: png,
    width: 1,
    height: 1,
    scale: 1
  }
  const path =
    kind === 'browser'
      ? saveBrowserScreenshot({ ...envelope, result: { format: 'png', data: png } }).result.path
      : saveComputerCliScreenshot({
          ...envelope,
          result: { screenshot, screenshotStatus: { state: 'captured' } }
        }).result.screenshot.path
  if (!path) {
    throw new Error('Expected a screenshot file')
  }
  expect(fs.readFileSync(path).toString('base64')).toBe(png)
  return dirname(path)
}

function withChat(run: (root: string, folder: string, session: string) => void) {
  const root = fs.mkdtempSync(join(tmpdir(), 'orca-capture-'))
  const session = randomUUID()
  const folder = nativeChatScratchFolderFor(root, session)
  try {
    for (const key of ['TMPDIR', 'TMP', 'TEMP', 'ORCA_USER_DATA_PATH']) {
      vi.stubEnv(key, root)
    }
    vi.stubEnv('ORCA_CLI_CWD', undefined)
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', undefined)
    vi.stubEnv('ORCA_BROWSER_SCREENSHOT_TMPDIR', undefined)
    vi.stubEnv('ORCA_COMPUTER_SCREENSHOT_TMPDIR', undefined)
    vi.stubEnv('ORCA_AGENT_SESSION_ID', session)
    vi.stubEnv('ORCA_CHAT_SCRATCH_DIR', folder)
    run(root, folder, session)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

it.each([
  ['browser', 'orca-browser-screenshots', 'ORCA_BROWSER_SCREENSHOT_TMPDIR'],
  ['computer', 'orca-computer-use', 'ORCA_COMPUTER_SCREENSHOT_TMPDIR']
] as const)(
  'isolates %s captures by chat and respects an explicit directory',
  (kind, subdir, override) => {
    withChat((root, folder, session) => {
      expect(capture(kind)).toBe(join(root, subdir))
      expect(fs.existsSync(folder)).toBe(false)

      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
      expect(capture(kind)).toBe(join(folder, `.${subdir}`))

      vi.stubEnv('ORCA_AGENT_SESSION_ID', randomUUID())
      expect(capture(kind)).toBe(join(root, subdir))
      vi.stubEnv('ORCA_AGENT_SESSION_ID', session)
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'other-profile'))
      expect(capture(kind)).toBe(join(root, subdir))
      vi.stubEnv('ORCA_USER_DATA_PATH', root)
      vi.stubEnv(override, join(root, 'custom'))
      expect(capture(kind)).toBe(join(root, 'custom'))
    })
  }
)

it('accepts redirected Windows profiles without treating a drive-relative or device path as one', () => {
  expect(isAbsoluteScreenshotProfile('C:/Users/agent/AppData', 'win32')).toBe(true)
  expect(isAbsoluteScreenshotProfile('\\\\files\\users\\agent\\AppData', 'win32')).toBe(true)
  expect(isAbsoluteScreenshotProfile('//files/users/agent/AppData', 'win32')).toBe(true)
  expect(isAbsoluteScreenshotProfile('\\\\?\\UNC\\files\\users\\agent\\AppData', 'win32')).toBe(
    true
  )
  for (const path of [
    'C:relative',
    '/relative',
    '//files',
    '//./pipe/test',
    '//?/GLOBALROOT',
    '//?/UNC/files',
    '//?/UNC/files/pipe/test',
    '//?/UNC/wsl.localhost/Ubuntu/home',
    '//./UNC/files/users',
    '//wsl$/Ubuntu/home'
  ]) {
    expect(isAbsoluteScreenshotProfile(path, 'win32')).toBe(false)
  }
})

it('falls back if the chat is removed between validation and creating the capture directory', () => {
  withChat((root, folder) => {
    fs.mkdirSync(folder, { recursive: true })
    const mkdir = fs.mkdirSync
    vi.spyOn(fs, 'mkdirSync').mockImplementationOnce((...args) => {
      fs.rmSync(folder, { recursive: true })
      return mkdir(...args)
    })
    expect(capture('browser')).toBe(join(root, 'orca-browser-screenshots'))
    expect(fs.existsSync(folder)).toBe(false)
  })
})

it('leaves pre-existing chat assets alone even if they look like expired captures', () => {
  withChat((root, folder) => {
    const output = join(folder, '.orca-computer-use')
    fs.mkdirSync(output, { recursive: true })
    const asset = join(output, 'orca-cli-old-screenshot.png')
    fs.writeFileSync(asset, 'keep')
    fs.utimesSync(asset, 1, 1)
    expect(capture('computer')).toBe(join(root, 'orca-computer-use'))
    expect(fs.readdirSync(output)).toEqual(['orca-cli-old-screenshot.png'])
    expect(fs.readFileSync(asset, 'utf8')).toBe('keep')
  })
})

it('sweeps only managed captures without writing through a hard-linked cleanup marker', () => {
  withChat((root, folder) => {
    fs.mkdirSync(folder, { recursive: true })
    const output = capture('computer')
    const expired = fs.readdirSync(output).find((file) => file.endsWith('-screenshot.png'))
    if (!expired) {
      throw new Error('Expected a screenshot')
    }
    fs.utimesSync(join(output, expired), 1, 1)
    fs.unlinkSync(join(output, '.last-cleanup'))
    const target = join(root, 'other-file')
    fs.writeFileSync(target, 'keep')
    fs.linkSync(target, join(output, '.last-cleanup'))
    const legacy = join(output, 'old-screenshot.png')
    fs.writeFileSync(legacy, 'keep')
    fs.utimesSync(legacy, 1, 1)

    expect(capture('computer')).toBe(output)
    expect(fs.existsSync(join(output, expired))).toBe(false)
    expect(fs.readFileSync(legacy, 'utf8')).toBe('keep')
    expect(fs.readFileSync(target, 'utf8')).toBe('keep')
    expect(fs.lstatSync(target).nlink).toBe(2)
  })
})
