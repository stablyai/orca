import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import { runWslExe } from '../execution/wsl-exe-process'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))
vi.mock('../execution/wsl-exe-process', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runWslExe: vi.fn()
}))
vi.mock('./wsl-installation', () => ({
  peekWslInstallation: vi.fn(() => 'present'),
  peekWslInstallationAndRefreshIfDue: vi.fn(() => 'present'),
  readWslInstallation: vi.fn(() => Promise.resolve('present'))
}))
vi.mock('./wsl-discovery-change', () => ({ notifyWslDiscoveryChanged: vi.fn() }))

// The catalog's lists live for the process, so each test loads fresh modules.
async function loadCatalog() {
  vi.resetModules()
  return import('./distro-catalog')
}

function listSync(text: string): void {
  const listed = Buffer.from(text, 'utf16le')
  // Like the real host: bytes only when asked for; otherwise UTF-16LE read as UTF-8 text.
  vi.mocked(runProcessSync).mockImplementation((spec) => ({
    code: 0,
    signal: null,
    stdout: listed.toString('utf8'),
    stdoutBytes: spec.captureStdoutAsBytes ? listed : undefined,
    stderr: '',
    timedOut: false
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('process', { ...process, platform: 'win32' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps a distro name outside ASCII on the sync wsl.exe --list path', async () => {
  const { listWslDistros } = await loadCatalog()
  listSync('开发环境\r\nUbuntu\r\n')
  expect(listWslDistros()).toEqual(['开发环境', 'Ubuntu'])
})

it('does not let the first list undo a newer registry removal', async () => {
  const { forgetUnregisteredWslDistro, getDefaultWslDistro, listWslDistrosAsync } =
    await loadCatalog()
  const { isWslDistroForgotten } = await import('./wsl-forgotten-distros')
  const old = Promise.withResolvers<string>()
  vi.mocked(runWslExe).mockReturnValueOnce(old.promise)
  const first = listWslDistrosAsync()
  forgetUnregisteredWslDistro('ubuntu')
  old.resolve('Ubuntu\r\nDebian\r\n')
  await first
  expect(isWslDistroForgotten('Ubuntu')).toBe(true)
  expect(getDefaultWslDistro({ cachedOnly: true })).not.toBe('Ubuntu')
})

it('drops a forgotten distro without listing again, and lists it again once re-imported', async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const { forgetUnregisteredWslDistro, listWslDistros, listWslDistrosAsync } = await loadCatalog()
  listSync('Ubuntu\r\nDebian\r\n')
  listWslDistros()
  vi.mocked(runProcessSync).mockClear()

  forgetUnregisteredWslDistro('ubuntu')
  expect(await listWslDistrosAsync()).toEqual(['Debian'])
  expect(runWslExe).not.toHaveBeenCalled()

  // The user re-imports it; a later list read re-probes (wsl --list never boots a distro).
  vi.mocked(runWslExe).mockResolvedValue('Ubuntu\r\nDebian\r\n')
  vi.setSystemTime(1_000_000 + 60_000)
  expect(await listWslDistrosAsync()).toEqual(['Ubuntu', 'Debian'])
  expect(runWslExe).toHaveBeenCalledTimes(1)

  // Listed again, nothing is forgotten, so reads go back to the lifetime list.
  vi.setSystemTime(1_000_000 + 180_000)
  await listWslDistrosAsync()
  expect(runWslExe).toHaveBeenCalledTimes(1)
  expect(runProcessSync).not.toHaveBeenCalled()
})
