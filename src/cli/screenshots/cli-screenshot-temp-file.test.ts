import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ComputerScreenshotData } from '#shared/computer/computer-use-runtime-types'
import { nativeChatScratchFolderFor } from '../../main/native-chat/conversation-files/native-chat-scratch-folder'
import { saveBrowserScreenshot } from '../browser/browser-format'
import { saveComputerCliScreenshot } from '../computer/computer-format'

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
  expect(readFileSync(path).toString('base64')).toBe(png)
  return dirname(path)
}

it.each([
  ['browser', 'orca-browser-screenshots', 'ORCA_BROWSER_SCREENSHOT_TMPDIR'],
  ['computer', 'orca-computer-use', 'ORCA_COMPUTER_SCREENSHOT_TMPDIR']
] as const)(
  'isolates %s captures by chat and respects an explicit directory',
  (kind, subdir, override) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-capture-'))
    const session = randomUUID()
    const folder = nativeChatScratchFolderFor(root, session)
    try {
      for (const key of ['TMPDIR', 'TMP', 'TEMP', 'ORCA_USER_DATA_PATH']) {
        vi.stubEnv(key, root)
      }
      vi.stubEnv('ORCA_CLI_CWD', undefined)
      vi.stubEnv('ORCA_CLI_WSL_DISTRO', undefined)
      vi.stubEnv(override, undefined)
      vi.stubEnv('ORCA_AGENT_SESSION_ID', session)
      vi.stubEnv('ORCA_CHAT_SCRATCH_DIR', folder)
      expect(capture(kind)).toBe(join(root, subdir))
      expect(existsSync(folder)).toBe(false)

      mkdirSync(folder, { recursive: true, mode: 0o700 })
      expect(capture(kind)).toBe(join(folder, subdir))

      vi.stubEnv('ORCA_AGENT_SESSION_ID', randomUUID())
      expect(capture(kind)).toBe(join(root, subdir))
      vi.stubEnv('ORCA_AGENT_SESSION_ID', session)
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'other-profile'))
      expect(capture(kind)).toBe(join(root, subdir))
      vi.stubEnv('ORCA_USER_DATA_PATH', root)
      vi.stubEnv(override, join(root, 'custom'))
      expect(capture(kind)).toBe(join(root, 'custom'))
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
