import { afterEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { providerSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { copyCodexLoginLink } from '../../codex-accounts/login/codex-copy-login'
import { signInReason } from '../../telemetry/sign-in-failure'
import { spawnProcess } from '@orca/process-host'
import { runCodexAppServerSession } from './codex-app-server-session'
import { spawnCodexAppServerConnection } from './codex-app-server-connection'
import {
  runCodexHookTrustGrantSession,
  type CodexHookTrustGrantRequest
} from './codex-app-server-client'

const STUB_SERVER_SOURCE = `
const config = JSON.parse(process.env.STUB_CONFIG)
require('node:fs').writeFileSync(config.pidFile, String(process.pid))
const trusted = new Set(config.hooks.filter(h => h.trustStatus === 'trusted').map(h => h.key))
let buffer = ''
function send(message) {
  const serialized = Buffer.from(JSON.stringify(message) + '\\n')
  if (config.scenario === 'split-unicode') {
    const marker = Buffer.from('é')
    const markerIndex = serialized.indexOf(marker)
    if (markerIndex !== -1) {
      process.stdout.write(serialized.subarray(0, markerIndex + 1))
      setTimeout(() => process.stdout.write(serialized.subarray(markerIndex + 1)), 5)
      return
    }
  }
  process.stdout.write(serialized)
}
function listing() {
  return {
    data: [{
      cwd: config.cwd,
      hooks: config.hooks.map(h => ({ ...h, trustStatus: trusted.has(h.key) ? 'trusted' : h.trustStatus })),
      warnings: [],
      errors: []
    }]
  }
}
if (config.scenario === 'no-subcommand') {
  process.stderr.write("error: unrecognized subcommand 'app-server'\\n")
  process.exit(2)
}
if (config.scenario === 'transient-stderr') {
  process.stderr.write('config loader: unexpected argument in value\\n')
  process.exit(1)
}
if (config.scenario === 'silent-exit-0') process.exit(0)
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ id: message.id, result: { userAgent: 'stub/0.0.0' } })
      continue
    }
    if (message.method === 'initialized') continue
    if (config.scenario === 'hang') continue
    if (message.method === 'hooks/list') {
      if (config.scenario === 'unknown-method') {
        send({ id: message.id, error: { code: -32601, message: 'Method not found' } })
        continue
      }
      send({ id: message.id, result: listing() })
      continue
    }
    if (message.method === 'config/batchWrite') {
      if (config.scenario === 'reject-write') {
        process.exit(9)
      }
      writeFileSyncSafe(config.recordFile, JSON.stringify(message.params))
      for (const key of Object.keys(message.params.edits[0].value)) trusted.add(key)
      send({ id: message.id, result: { status: 'ok', version: 'v1', filePath: config.cwd + '/config.toml' } })
      continue
    }
  }
})
process.stdin.on('end', () => process.exit(0))
function writeFileSyncSafe(file, contents) { require('node:fs').writeFileSync(file, contents) }
`

let tempRoots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of tempRoots) {
    rmSync(root, { recursive: true, force: true })
  }
  tempRoots = []
})

type StubHook = {
  key: string
  command: string | null
  currentHash: string
  trustStatus: string
}

function createStubRequest(
  options: {
    scenario: string
    hooks: StubHook[]
    expectedTrustKeys: string[]
    managedCommand: string
    timeoutMs?: number
  },
  onTestFinished?: TestContext['onTestFinished']
): { request: CodexHookTrustGrantRequest; recordFile: string; pidFile: string } {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-stub-'))
  if (onTestFinished) {
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  } else {
    tempRoots.push(root)
  }
  const stubPath = join(root, 'stub-app-server.cjs')
  writeFileSync(stubPath, STUB_SERVER_SOURCE)
  const recordFile = join(root, 'batch-write-params.json')
  const pidFile = join(root, 'app-server.pid')
  return {
    recordFile,
    pidFile,
    request: {
      invocation: {
        command: process.execPath,
        cliPath: null,
        args: [stubPath],
        env: {
          STUB_CONFIG: JSON.stringify({
            scenario: options.scenario,
            hooks: options.hooks,
            cwd: root,
            recordFile,
            pidFile
          })
        },
        timeoutMs: options.timeoutMs ?? 10_000
      },
      hooksListCwd: root,
      expectedTrustKeys: options.expectedTrustKeys,
      managedCommand: options.managedCommand
    }
  }
}

const MANAGED_COMMAND = "/bin/sh '/tmp/orca/codex-hook.sh'"

function managedHook(key: string, trustStatus = 'untrusted'): StubHook {
  return { key, command: MANAGED_COMMAND, currentHash: `sha256:hash-of-${key}`, trustStatus }
}

it('recognizes a Windows bare command without blaming a missing working folder or another program', () => {
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const error = { code: 'ENOENT', path: 'C:\\WINDOWS\\System32\\CoDeX.EXE' }
  const root = mkdtempSync(join(tmpdir(), 'codex-cwd-'))
  tempRoots.push(root)
  const missing = join(root, 'missing')
  expect(providerSpawnAbsence(error, 'codex')).toBe('executable')
  expect(providerSpawnAbsence(error, 'codex', missing)).toBe('launchFolder')
  const folderError = Object.assign(new Error('spawn codex ENOENT'), error, {
    providerLaunchFolderMissing: true
  })
  expect(providerSpawnAbsence(folderError, 'codex')).toBe('launchFolder')
  expect(providerSpawnAbsence(error, 'node')).toBeNull()
  expect(providerSpawnAbsence(error, 'D:\\bin\\codex.exe')).toBeNull()
  expect(providerSpawnAbsence({ ...error, path: 'C:\\bin\\codex.txt' }, 'codex')).toBeNull()
  const program = join(root, 'codex.exe')
  writeFileSync(program, '')
  expect(providerSpawnAbsence({ ...error, path: program }, 'codex', program)).toBeNull()
  platform.mockReturnValue('linux')
  expect(providerSpawnAbsence(error, 'codex')).toBeNull()
})

it.each(['absolute path', 'Windows bare name'])(
  'reports a missing login program even if the pipe closes first (%s)',
  async (target) => {
    const home = mkdtempSync(join(tmpdir(), 'codex-missing-'))
    tempRoots.push(home)
    if (target === 'Windows bare name') {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    }
    const failure = await copyCodexLoginLink({
      command: target === 'Windows bare name' ? basename(home) : join(home, 'missing'),
      hostEnv: { CODEX_HOME: home },
      wsl: null,
      timeoutMs: 5000,
      cancellation: { isCancelled: () => false, setSpawnedCancel: () => {} },
      authenticated: () => false,
      onAuthUrl: () => {}
    }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ message: 'Codex CLI not found.' })
    expect(signInReason(failure)).toBe('cli_missing')
  }
)

it('leaves a Windows Codex that is only a codex.ps1 to the sign-in console', async () => {
  const home = mkdtempSync(join(tmpdir(), 'codex-ps1-'))
  tempRoots.push(home)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const signIn = () =>
    copyCodexLoginLink({
      command: 'codex',
      hostEnv: { CODEX_HOME: home, PATH: home },
      wsl: null,
      timeoutMs: 5000,
      cancellation: { isCancelled: () => false, setSpawnedCancel: () => {} },
      authenticated: () => false,
      onAuthUrl: () => {},
      openAuthUrl: () => {}
    })
  await expect(signIn()).rejects.toThrow('Codex CLI not found.')
  writeFileSync(join(home, 'codex.ps1'), '')
  await expect(signIn()).resolves.toBe('console')
})

it('keeps the startup diagnostic when the server exits before initialization', async () => {
  const { request } = createStubRequest({
    scenario: 'transient-stderr',
    hooks: [],
    expectedTrustKeys: [],
    managedCommand: MANAGED_COMMAND
  })
  await expect(runCodexAppServerSession(request.invocation, async () => {})).rejects.toThrow(
    'config loader: unexpected argument in value'
  )
})

it('delivers buffered stdout deltas before onExit when the app-server exits immediately', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-drain-'))
  tempRoots.push(root)
  // Exercise the unsupervised child-process path where exit arrives before stdout EOF.
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  let sawExit = false
  const beforeExit: string[] = []
  const afterExit: string[] = []
  const exited = Promise.withResolvers<void>()
  const delta = (text: string) =>
    JSON.stringify({
      method: 'item/agentMessage/delta',
      params: { threadId: 't1', turnId: 'turn-1', itemId: 'msg-1', delta: text }
    })
  const lines = `${delta('hello ')}\n${delta('before exit')}\n`
  const script = `process.stdin.once('data', () => { require('node:fs').writeSync(1, ${JSON.stringify(lines)}); process.exit(1) })`
  const connection = await spawnCodexAppServerConnection(
    { command: process.execPath, args: ['-e', script], cwd: root },
    {
      sharedServer: true,
      onNotification: (method, params) => {
        if (
          method === 'item/agentMessage/delta' &&
          params &&
          typeof params === 'object' &&
          'delta' in params
        ) {
          ;(sawExit ? afterExit : beforeExit).push(String(params.delta))
        }
      },
      onExit: () => {
        sawExit = true
        exited.resolve()
      }
    },
    (spec) => {
      const child = spawnProcess(spec)
      // Hold pipe reads until after exit fires so exit reliably precedes stdout EOF.
      child.stdout?.pause()
      child.once('exit', () => queueMicrotask(() => child.stdout?.resume()))
      return child
    }
  )
  connection.notify('go')
  await exited.promise
  await connection.close()
  expect(sawExit).toBe(true)
  expect(beforeExit.join('')).toBe('hello before exit')
  expect(afterExit).toEqual([])
})

describe('runCodexHookTrustGrantSession', () => {
  it('rejects duplicate normalized aliases that conceal a missing expected key', async () => {
    const aliasedKey = 'C:\\Users\\Ada\\.codex\\hooks.json:session_start:0:0'
    const { request, recordFile } = createStubRequest({
      scenario: 'happy',
      hooks: [
        managedHook(aliasedKey),
        managedHook('c:/users/ada/.codex/hooks.json:session_start:0:0')
      ],
      expectedTrustKeys: [aliasedKey, 'C:\\Users\\Ada\\.codex\\hooks.json:stop:0:0'],
      managedCommand: MANAGED_COMMAND
    })

    await expect(runCodexHookTrustGrantSession(request)).resolves.toMatchObject({
      outcome: 'verify-failed',
      reasonClass: 'list-mismatch'
    })
    expect(existsSync(recordFile)).toBe(false)
  })

  it('decodes JSONL when a non-ASCII hook path is split across stdout chunks', async () => {
    const command = "/bin/sh '/tmp/rené/codex-hook.sh'"
    const key = '/home/rené/.codex/hooks.json:session_start:0:0'
    const { request } = createStubRequest({
      scenario: 'split-unicode',
      hooks: [{ ...managedHook(key), command }],
      expectedTrustKeys: [key],
      managedCommand: command,
      timeoutMs: 2_000
    })

    await expect(runCodexHookTrustGrantSession(request)).resolves.toMatchObject({
      outcome: 'granted',
      entries: [{ key }]
    })
  })
})
