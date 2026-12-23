import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as environment from '../../../../../shared/app-lifecycle/app-environment'
import { linkVoiceChat, linkedVoiceChat } from './voice-chat-links'

let folder: string
let file: string

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-voice-links-'))
  file = join(folder, 'voice-chats.json')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: links read only the data folder.
  const app = { getPath: () => folder } as unknown as ReturnType<
    typeof environment.getAppEnvironment
  >
  vi.spyOn(environment, 'getAppEnvironment').mockReturnValue(app)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

test('chats linked together keep each other', async () => {
  await Promise.all([linkVoiceChat('a', 'voice-a'), linkVoiceChat('b', 'voice-b')])
  expect(await linkedVoiceChat('a')).toBe('voice-a')
  expect(await linkedVoiceChat('b')).toBe('voice-b')
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'links that cannot be read are not saved over',
  async () => {
    writeFileSync(file, '{"a":"voice-a"}')
    chmodSync(file, 0o000)
    await expect(linkVoiceChat('b', 'voice-b')).rejects.toThrow()
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe('{"a":"voice-a"}')
  }
)
