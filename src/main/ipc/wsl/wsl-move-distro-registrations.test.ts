// The bridge cards re-ask on every window focus; main must answer from one shared reg.exe read
// per minute across windows, and never run wsl.exe (which could start the WSL service or a distro).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const spawned = vi.hoisted((): string[] => [])
const gate = vi.hoisted(() => ({ open: true, serving: true, regFails: 0 }))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      handlers.set(channel, listener),
    removeHandler: (channel: string) => handlers.delete(channel)
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => gate.open,
  wslHostsGateOpen: () => gate.open,
  wslHostsOptedIn: () => true,
  wslHostsServing: () => gate.serving
}))
const LXSS = [
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{11111111-1111-1111-1111-111111111111}',
  '    DistributionName    REG_SZ    Ubuntu',
  '    Version    REG_DWORD    0x2',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{22222222-2222-2222-2222-222222222222}',
  '    DistributionName    REG_SZ    Legacy',
  '    Version    REG_DWORD    0x1',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{33333333-3333-3333-3333-333333333333}',
  '    DistributionName    REG_SZ    docker-desktop',
  '    Version    REG_DWORD    0x2',
  ''
].join('\r\n')
vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { program: string }) => {
    spawned.push(spec.program)
    // A reg.exe that times out or fails exits non-zero.
    const code = gate.regFails > 0 ? (gate.regFails--, 1) : 0
    return { code, stdout: LXSS, stdoutBytes: Buffer.from(LXSS) }
  }
}))
vi.mock('../../windows/reg-exe-output-decoding', () => ({
  decodeRegExeOutput: async (bytes: Buffer) => bytes.toString('utf8')
}))
vi.mock('../../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => {
    throw new Error('no addon in tests')
  }
}))

const platform = process.platform
// Each test starts well past the previous one's shared minute, so no cached read carries over.
const TEST_SPACING_MS = 10 * 60_000
let now = 1_000_000
let handler: ((...args: unknown[]) => unknown) | undefined

const ask = async (sender: number, request?: unknown): Promise<unknown> =>
  handler?.({ sender: { id: sender } }, request)

// The handlers' module graph is large: import it once, not per test (a cold import took 16 s).
beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const { registerWslMoveHandlers } = await import('./wsl-move-handlers')
  registerWslMoveHandlers(
    () => '/tmp/orca-test-user-data',
    () => true
  )
  handler = handlers.get('wslMove:distroRegistrations')
}, 120_000)

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  now += TEST_SPACING_MS
  spawned.length = 0
  Object.assign(gate, { open: true, serving: true, regFails: 0 })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})
afterAll(() => {
  vi.restoreAllMocks()
})

describe('wslMove:distroRegistrations', () => {
  it('answers N focus re-reads from 2 windows within a minute with 1 reg.exe read, 0 wsl.exe', async () => {
    const answers: unknown[] = []
    for (let focus = 0; focus < 10; focus += 1) {
      now += 5_000
      answers.push(await ask(focus % 2 === 0 ? 1 : 2))
    }
    expect(answers.at(-1)).toEqual([
      { name: 'Ubuntu', version: 2 },
      { name: 'Legacy', version: 1 }
    ])
    expect(spawned.filter((program) => /reg\.exe$/i.test(program))).toHaveLength(1)
    expect(spawned.filter((program) => /wsl\.exe$/i.test(program))).toHaveLength(0)
    expect(spawned).toHaveLength(1)
  })

  it('reads again after the minute, and at once for Check again', async () => {
    await ask(1)
    now += 59_999
    await ask(2)
    expect(spawned).toHaveLength(1)
    now += 1
    await ask(1)
    expect(spawned).toHaveLength(2)
    await ask(2, { fresh: true })
    expect(spawned).toHaveLength(3)
  })

  it("leaves out Docker Desktop's distros, which can't be hosts", async () => {
    const answer = await ask(1)
    expect(answer).not.toContainEqual(expect.objectContaining({ name: 'docker-desktop' }))
  })

  it('answers in serve-only, where the cards still show', async () => {
    Object.assign(gate, { open: false, serving: true })
    expect(await ask(1)).toHaveLength(2)
  })

  it('keeps a failed read 15 s across focus asks, then reads again; Check again reads at once', async () => {
    gate.regFails = 2
    expect(await ask(1)).toBeNull()
    now += 5_000
    expect(await ask(2)).toBeNull()
    now += 5_000
    expect(await ask(1)).toBeNull()
    expect(spawned).toHaveLength(1)
    now += 5_000
    expect(await ask(2)).toBeNull()
    expect(spawned).toHaveLength(2)
    expect(await ask(1, { fresh: true })).toHaveLength(2)
    expect(spawned).toHaveLength(3)
  })
})
