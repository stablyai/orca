import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyAntigravityEmptyModelList,
  parseAntigravityModelListNetworkErrorFromLog,
  readAntigravityModelListNetworkError
} from './antigravity-model-list-network-error'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'orca-agy-models-net-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const BOOT = 'I1218 02:04:31.000000       1 serve.go:30] Starting ACP server (pid 1)'
const LOAD_CODE_ASSIST_EOF =
  'E1218 02:04:32.368304     205 errorreport.go:287] failed to resolve user tier from LoadCodeAssist: Post "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF'
const ADVERTISED =
  'I1218 02:04:33.000000     205 session_handlers.go:400] Advertising available models to client: current=gemini-4-neon, count=20'
const AUTH_MODE_SKIPPED =
  'I1218 02:04:32.500000     205 model_configs.go:240] Auth mode is unspecified, skipping fetchAvailableModels and returning empty response'

describe('parseAntigravityModelListNetworkErrorFromLog', () => {
  it('recognizes a transient loadCodeAssist EOF in the latest boot section', () => {
    expect(
      parseAntigravityModelListNetworkErrorFromLog([BOOT, LOAD_CODE_ASSIST_EOF].join('\n'))
    ).toEqual({
      detail: 'EOF'
    })
  })

  it('recognizes timeouts and DNS failures as transient', () => {
    const timeout = [
      BOOT,
      'E1216 18:32:44.548384      76 errorreport.go:287] failed to resolve user tier from LoadCodeAssist: Post "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": dial tcp 172.217.113.4:443: i/o timeout'
    ].join('\n')
    expect(parseAntigravityModelListNetworkErrorFromLog(timeout)).toEqual({
      detail: 'dial tcp 172.217.113.4:443: i/o timeout'
    })

    const dns = [
      BOOT,
      'E1214 07:45:07.808628   16464 errorreport.go:287] failed to resolve user tier from LoadCodeAssist: Post "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host'
    ].join('\n')
    expect(parseAntigravityModelListNetworkErrorFromLog(dns)).toEqual({
      detail: 'dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host'
    })
  })

  it('leaves permanent auth-mode and permission failures final', () => {
    expect(
      parseAntigravityModelListNetworkErrorFromLog([BOOT, AUTH_MODE_SKIPPED].join('\n'))
    ).toBeNull()
    const denied = [
      BOOT,
      'E1218 02:04:32.368304     205 errorreport.go:287] failed to resolve user tier from LoadCodeAssist: PERMISSION_DENIED (code 403)'
    ].join('\n')
    expect(parseAntigravityModelListNetworkErrorFromLog(denied)).toBeNull()
  })

  it('lets an advertised model list, a new boot, or a skipped fetch supersede an earlier failure', () => {
    expect(
      parseAntigravityModelListNetworkErrorFromLog(
        [BOOT, LOAD_CODE_ASSIST_EOF, ADVERTISED].join('\n')
      )
    ).toBeNull()
    expect(
      parseAntigravityModelListNetworkErrorFromLog(
        [BOOT, LOAD_CODE_ASSIST_EOF, BOOT.replace('pid 1', 'pid 2')].join('\n')
      )
    ).toBeNull()
    expect(
      parseAntigravityModelListNetworkErrorFromLog(
        [BOOT, LOAD_CODE_ASSIST_EOF, AUTH_MODE_SKIPPED].join('\n')
      )
    ).toBeNull()
  })
})

describe('classifyAntigravityEmptyModelList', () => {
  it('reads only this launch’s log and refuses classification once the start is cancelled', async () => {
    const root = await makeTempDir()
    const logFile = join(root, 'agy.log')
    await fs.writeFile(logFile, [BOOT, LOAD_CODE_ASSIST_EOF].join('\n'))
    const launchedAtMs = 1_800_000_000_000
    const fresh = new Date(launchedAtMs)
    await fs.utimes(logFile, fresh, fresh)
    const input = {
      args: ['acp', '--log-file', logFile],
      cwd: root,
      env: { HOME: root },
      pid: 1,
      launchedAtMs
    }

    expect(await readAntigravityModelListNetworkError(input)).toEqual({ detail: 'EOF' })
    expect(
      await classifyAntigravityEmptyModelList({ ...input, signal: new AbortController().signal })
    ).toBe('transient')

    const aborted = new AbortController()
    aborted.abort()
    expect(await classifyAntigravityEmptyModelList({ ...input, signal: aborted.signal })).toBeNull()

    const stale = new Date(launchedAtMs - 60_000)
    await fs.utimes(logFile, stale, stale)
    expect(await readAntigravityModelListNetworkError(input)).toBeNull()
  })

  it('reads only this process’s server log and ignores another pid’s failure', async () => {
    const root = await makeTempDir()
    const geminiDir = join(root, '.gemini')
    const logDir = join(geminiDir, 'slot-1', 'log')
    await fs.mkdir(logDir, { recursive: true })
    const launchedAtMs = 1_800_000_000_000
    const fresh = new Date(launchedAtMs)
    const otherPidLog = join(logDir, 'acp-server-20261218_020000-11111.log')
    const ownPidLog = join(logDir, 'acp-server-20261218_020001-22222.log')
    await fs.writeFile(otherPidLog, [BOOT, LOAD_CODE_ASSIST_EOF].join('\n'))
    await fs.writeFile(ownPidLog, [BOOT, ADVERTISED].join('\n'))
    await fs.utimes(otherPidLog, fresh, fresh)
    await fs.utimes(ownPidLog, fresh, fresh)
    const input = {
      args: ['acp', '--gemini-dir', geminiDir, '--app-data-dir', 'slot-1'],
      cwd: root,
      env: { HOME: root },
      pid: 22222,
      launchedAtMs
    }

    expect(await readAntigravityModelListNetworkError(input)).toBeNull()

    await fs.appendFile(ownPidLog, `\n${LOAD_CODE_ASSIST_EOF}`)
    await fs.utimes(ownPidLog, fresh, fresh)
    expect(await readAntigravityModelListNetworkError(input)).toEqual({ detail: 'EOF' })

    const stale = new Date(launchedAtMs - 60_000)
    await fs.utimes(ownPidLog, stale, stale)
    expect(await readAntigravityModelListNetworkError(input)).toBeNull()
  })
})
