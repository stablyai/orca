import { AsyncLocalStorage } from 'node:async_hooks'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { rename } from 'node:fs/promises'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import * as homePaths from '../../configuration/homes/codex-home-paths'
import { CodexAccountHistoryPasses } from './codex-account-history-passes'
import { WRITER_LOCKS } from './codex-thread-writer-locks'

vi.mock('electron', () => ({ app: {} }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFsPromises>()
  return { ...fs, rename: vi.fn(fs.rename) }
})
const fs = await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
const runOutsideConfigLane = AsyncLocalStorage.snapshot()

let mirrorBeforePublish: (() => void) | undefined
vi.mock('../../trust/project-trust/codex-project-trust-worker-spawn', async () => {
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const { handleCodexProjectTrustRequest } =
    await import('../../trust/project-trust/codex-project-trust-worker-entry')
  return {
    spawnCodexProjectTrustWorker: inProcessWorker(
      (request: Parameters<typeof handleCodexProjectTrustRequest>[0]) => {
        if ('configPath' in request) {
          mirrorBeforePublish?.()
        }
        return handleCodexProjectTrustRequest(request)
      }
    ).factory
  }
})

it('keeps the launch mirror settings when sharing Codex history during its write', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-sqlite-home-')))
  const runtimeHomePath = join(root, 'account')
  const systemHomePath = join(root, 'system')
  const configPath = join(runtimeHomePath, 'config.toml')
  const homes = { runtimeHomePath, systemHomePath, guestHome: true }
  try {
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
    vi.stubEnv('CODEX_SQLITE_HOME', undefined)
    vi.spyOn(homePaths, 'getSystemCodexHomePath').mockReturnValue(systemHomePath)
    mkdirSync(runtimeHomePath)
    mkdirSync(join(systemHomePath, WRITER_LOCKS), { recursive: true })
    symlinkSync(join(systemHomePath, WRITER_LOCKS), join(runtimeHomePath, WRITER_LOCKS), 'junction')
    if (process.platform === 'win32') {
      writeFileSync(join(runtimeHomePath, '.orca-managed-home'), 'fixture\n')
    }
    writeFileSync(configPath, 'model = "before-mirror"\n')
    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "from-mirror"\n')

    mirrorBeforePublish = () => {
      mirrorBeforePublish = undefined
      runOutsideConfigLane(() => syncSystemConfigIntoManagedCodexHome(homes))
    }
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === configPath) {
        mirrorBeforePublish?.()
      }
      return fs.rename(from, to)
    })

    await new CodexAccountHistoryPasses({
      sharedHomes: () => [runtimeHomePath],
      wslHomeCount: () => 0
    }).run(runtimeHomePath, true, { forLaunch: true })
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    const config = readFileSync(configPath, 'utf8')
    expect(config).toContain('model = "from-mirror"')
    expect(config).toContain(`sqlite_home = ${JSON.stringify(systemHomePath)}`)
  } finally {
    mirrorBeforePublish = undefined
    vi.mocked(rename).mockImplementation(fs.rename)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { force: true, recursive: true })
  }
})

it('restores an interrupted config publication before completing an unshare', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-sqlite-home-recovery-'))
  const runtimeHomePath = join(root, 'account')
  const configPath = join(runtimeHomePath, 'config.toml')
  const heldPath = `${configPath}.orca-guarded`
  try {
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
    vi.spyOn(homePaths, 'getSystemCodexHomePath').mockReturnValue(join(root, 'store'))
    mkdirSync(runtimeHomePath)
    writeFileSync(
      configPath,
      'model = "keep"\nsqlite_home = "/store" # orca: Codex history shared across accounts\n'
    )
    renameSync(configPath, heldPath)

    await new CodexAccountHistoryPasses({ sharedHomes: () => null, wslHomeCount: () => 0 }).run(
      runtimeHomePath,
      false,
      { forLaunch: true }
    )
    expect(existsSync(heldPath)).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toBe('model = "keep"\n')
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { force: true, recursive: true })
  }
})
