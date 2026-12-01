import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as actualFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const realpathSyncSpy = vi.hoisted(() => vi.fn())

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof actualFs>()
  realpathSyncSpy.mockImplementation((...args: Parameters<typeof actual.realpathSync>) =>
    actual.realpathSync(...args)
  )
  return {
    ...actual,
    realpathSync: realpathSyncSpy
  }
})

import {
  invalidateHiddenProbeCwd,
  recoverHiddenProbeCwd,
  resolveHiddenProbeCwd
} from './hidden-probe-cwd'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'

const CODEX_INIT_SERVER_SCRIPT = `
let buf = ''
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', (chunk) => {
  buf += chunk.toString()
  let idx
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n')
    } else if (msg.method === 'ping') {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { pong: true } }) + '\\n')
    }
  }
})
`

describe('hidden-probe-cwd cache and recovery', () => {
  let tempDir: string
  let previousUserDataPath: string | undefined

  beforeEach(() => {
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    tempDir = actualFs.mkdtempSync(join(tmpdir(), 'orca-hidden-probe-cwd-test-'))
    invalidateHiddenProbeCwd()
  })

  afterEach(() => {
    invalidateHiddenProbeCwd()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    actualFs.rmSync(tempDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('recovers and succeeds in runAgentModelCatalogListing after the cached folder is deleted', async () => {
    const root = join(tempDir, 'catalog-recovery')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    actualFs.rmSync(cwd, { recursive: true, force: true })

    const output = await runAgentModelCatalogListing(
      {
        command: process.execPath,
        args: ['-e', 'process.stdout.write("catalog-ok")'],
        cwd
      },
      { site: 'hidden-probe-cwd-test', timeoutMs: 10_000 }
    )

    expect(output).toBe('catalog-ok')
    expect(actualFs.existsSync(cwd)).toBe(true)
  })

  it('recovers and succeeds in runCodexAppServerSession after the cached folder is deleted', async () => {
    const root = join(tempDir, 'codex-session-recovery')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    actualFs.rmSync(cwd, { recursive: true, force: true })

    const result = await runCodexAppServerSession(
      {
        command: process.execPath,
        args: ['-e', CODEX_INIT_SERVER_SCRIPT],
        cwd,
        cliPath: null,
        timeoutMs: 10_000,
        allowHost: false
      },
      async (rpc) => rpc.request('ping')
    )

    expect(result).toEqual({ pong: true })
    expect(actualFs.existsSync(cwd)).toBe(true)
  })

  it('shares in-flight recovery across concurrent probes and skips recovery when folder exists', async () => {
    const root = join(tempDir, 'concurrent-recovery')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    const enoent = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })

    expect(await recoverHiddenProbeCwd(cwd, enoent)).toBeNull()

    actualFs.rmSync(cwd, { recursive: true, force: true })
    const [first, second] = await Promise.all([
      recoverHiddenProbeCwd(cwd, enoent),
      recoverHiddenProbeCwd(cwd, enoent)
    ])
    expect(first).toBe(cwd)
    expect(second).toBe(cwd)
    expect(actualFs.existsSync(cwd)).toBe(true)
  })

  it('surfaces the underlying error when async recovery cannot recreate the folder', async () => {
    const root = join(tempDir, 'recovery-failure')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    actualFs.rmSync(cwd, { recursive: true, force: true })
    // Blocking the folder path with a regular file forces async mkdir to fail with EEXIST/ENOTDIR.
    actualFs.writeFileSync(cwd, 'not-a-directory')

    const enoent = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
    await expect(recoverHiddenProbeCwd(cwd, enoent)).rejects.toThrow(/EEXIST|ENOTDIR/)
  })

  it('rejects root-like paths without caching, including after invalidation', () => {
    const root = join(tempDir, 'unsafe-root')

    realpathSyncSpy.mockReturnValueOnce('/')
    expect(() => resolveHiddenProbeCwd({ userDataPath: root })).toThrow(
      'Hidden probe cwd is not a safe directory: /'
    )

    realpathSyncSpy.mockReturnValueOnce('C:\\')
    expect(() => resolveHiddenProbeCwd({ userDataPath: root })).toThrow(
      'Hidden probe cwd is not a safe directory: C:\\'
    )

    const valid = resolveHiddenProbeCwd({ userDataPath: root })
    expect(valid).toContain('rate-limit-pty-cwd')

    invalidateHiddenProbeCwd({ userDataPath: root })
    realpathSyncSpy.mockReturnValueOnce('/')
    expect(() => resolveHiddenProbeCwd({ userDataPath: root })).toThrow(
      'Hidden probe cwd is not a safe directory: /'
    )
  })
})
