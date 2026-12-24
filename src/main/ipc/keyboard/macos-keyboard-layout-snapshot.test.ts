import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileMock, accessMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  accessMock: vi.fn()
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, execFile: execFileMock }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, access: accessMock }
})

type HelperCallback = (error: Error | null, stdout: string) => void

const ANSI = 40
const JIS = 42

describe('cached macOS keyboard layout', () => {
  const originalPlatform = process.platform
  const pendingReads: HelperCallback[] = []
  let keyboardType: number | null = ANSI
  const loadLayout = () => import('./macos-keyboard-layout-snapshot')
  let layout: Awaited<ReturnType<typeof loadLayout>>

  async function readAnswering(inputSourceId: string): Promise<string | null | undefined> {
    execFileMock.mockImplementation((_file, _args, _options, callback: HelperCallback) =>
      callback(null, JSON.stringify({ inputSourceId, keyCharacters: {} }))
    )
    return (await layout.readMacKeyboardLayoutSnapshot())?.inputSourceId
  }

  beforeEach(async () => {
    vi.resetModules()
    execFileMock.mockReset()
    accessMock.mockReset().mockResolvedValue(undefined)
    pendingReads.length = 0
    keyboardType = ANSI
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    layout = await loadLayout()
    layout.setMacKeyboardLayoutSnapshotCaching(() => keyboardType)
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  })

  it('reads again only after the input source or the physical keyboard changes', async () => {
    expect(await readAnswering('us')).toBe('us')
    expect(await readAnswering('unused')).toBe('us')
    layout.invalidateMacKeyboardLayoutSnapshot()
    expect(await readAnswering('french')).toBe('french')
    keyboardType = JIS
    expect(await readAnswering('french on jis')).toBe('french on jis')
    expect(execFileMock).toHaveBeenCalledTimes(3)
  })

  it('never reuses a layout when it could miss a change', async () => {
    keyboardType = null
    expect(await readAnswering('us')).toBe('us')
    expect(await readAnswering('french')).toBe('french')
    layout.setMacKeyboardLayoutSnapshotCaching(null)
    expect(await readAnswering('german')).toBe('german')
  })

  it.each([
    ['input-source', () => layout.invalidateMacKeyboardLayoutSnapshot()],
    ['keyboard', () => void (keyboardType = JIS)]
  ])('does not keep a layout whose read spanned an %s change', async (_name, change) => {
    execFileMock.mockImplementation((_file, _args, _options, callback: HelperCallback) => {
      pendingReads.push(callback)
    })
    const spanning = layout.readMacKeyboardLayoutSnapshot()
    await vi.waitFor(() => expect(pendingReads).toHaveLength(1))
    change()
    pendingReads[0](null, JSON.stringify({ inputSourceId: 'stale', keyCharacters: {} }))
    await spanning
    keyboardType = ANSI
    expect(await readAnswering('fresh')).toBe('fresh')
  })
})
