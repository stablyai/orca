import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { isOrcaSilencedByFocus } from './notification-focus-state'

const { readPriorityOnlyProfile } = vi.hoisted(() => ({
  readPriorityOnlyProfile: vi.fn<() => number[]>()
}))

// The captured registry data below names upstream's app id.
vi.mock('./windows-notification-app-user-model-id', () => ({
  getWindowsNotificationAppUserModelId: () => 'com.stablyai.orca'
}))
// Priority only, as @orca/windows-notifications reports it.
vi.mock('node:module', () => ({ createRequire: () => () => ({ getFocusAssistState: () => 1 }) }))
vi.mock('../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => ({
    HK: { CU: 0x80000001, LM: 0x80000002 },
    getRegistryKey: () => ({ Data: { name: 'Data', type: 3, value: readPriorityOnlyProfile() } })
  })
}))

// Data values Windows 11 25H2 wrote when com.stablyai.orca was added to, then removed from, the
// Priority only list through the shell's QuietHours service.
const LISTS_ORCA =
  '43 42 01 00 0A 02 01 00 2A 06 FB 8A 91 D9 06 2A 2B 0E 3E 43 42 01 00 C2 0A 01 CD 14 06 02 05 ' +
  '00 01 01 01 02 01 03 01 04 00 CC 28 12 01 11 63 00 6F 00 6D 00 2E 00 73 00 74 00 61 00 62 00 ' +
  '6C 00 79 00 61 00 69 00 2E 00 6F 00 72 00 63 00 61 00 00 00 00 00'
const LISTS_NO_APPS =
  '43 42 01 00 0A 02 01 00 2A 06 AC 8B 91 D9 06 2A 2B 0E 17 43 42 01 00 C2 0A 01 CD 14 06 02 05 ' +
  '00 01 01 01 02 01 03 01 04 00 00 00 00 00'

const bytes = (hex: string): number[] => hex.split(' ').map((byte) => Number.parseInt(byte, 16))

describe('Windows Focus Assist Priority only', () => {
  const platform = process.platform
  beforeAll(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
  afterAll(() => Object.defineProperty(process, 'platform', { value: platform }))

  it('lets the sound play when the priority list names Orca', async () => {
    readPriorityOnlyProfile.mockReturnValue(bytes(LISTS_ORCA))
    await expect(isOrcaSilencedByFocus()).resolves.toBe(false)
  })

  it('keeps the sound muted when the priority list omits Orca', async () => {
    readPriorityOnlyProfile.mockReturnValue(bytes(LISTS_NO_APPS))
    await expect(isOrcaSilencedByFocus()).resolves.toBe(true)
  })

  it('keeps the sound muted when the priority list cannot be read', async () => {
    readPriorityOnlyProfile.mockImplementation(() => {
      throw new Error('RegOpenKeyExW failed with status 5')
    })
    await expect(isOrcaSilencedByFocus()).resolves.toBe(true)
  })
})
