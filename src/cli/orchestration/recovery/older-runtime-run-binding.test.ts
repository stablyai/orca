import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  explainOlderRuntimeRunRequired,
  olderRuntimeUnboundRunNext
} from './older-runtime-run-binding'

function extractBacktickCommand(text: string): string {
  const match = /`([^`]+)`/.exec(text)
  expect(match).not.toBeNull()
  return match ? match[1] : ''
}

describe('older-runtime Run hint quoting', () => {
  let root = ''
  let spacedStub = ''

  beforeAll(() => {
    if (process.platform === 'win32') {
      return
    }
    root = mkdtempSync(path.join(tmpdir(), 'orca-older-runtime-hint-'))
    const spacedDir = path.join(root, 'a b')
    mkdirSync(spacedDir, { recursive: true })
    spacedStub = path.join(spacedDir, 'orca')
    const nodeExec = `'${process.execPath.replaceAll("'", "'\\''")}'`
    writeFileSync(
      spacedStub,
      `#!/bin/sh\nexec ${nodeExec} -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@"\n`
    )
    chmodSync(spacedStub, 0o755)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'quotes executable paths with spaces and special run IDs so pasted hints execute intact in sh',
    async () => {
      vi.stubEnv('ORCA_CLI_COMMAND', spacedStub)

      const runUseCommand = extractBacktickCommand(olderRuntimeUnboundRunNext('run_1'))
      const runUseResult = spawnSync('/bin/sh', ['-c', runUseCommand], { encoding: 'utf8' })
      expect(runUseResult.status).toBe(0)
      expect(JSON.parse(runUseResult.stdout)).toEqual([
        'orchestration',
        'run-use',
        '--id',
        'run_1',
        '--json'
      ])

      const injectionMarker = path.join(root, 'run-id-injected')
      const trickyRunId = `run's $(touch ${injectionMarker})`
      const trickyRunUseCommand = extractBacktickCommand(olderRuntimeUnboundRunNext(trickyRunId))
      const trickyResult = spawnSync('/bin/sh', ['-c', trickyRunUseCommand], { encoding: 'utf8' })
      expect(trickyResult.status).toBe(0)
      expect(existsSync(injectionMarker)).toBe(false)
      expect(JSON.parse(trickyResult.stdout)).toEqual([
        'orchestration',
        'run-use',
        '--id',
        trickyRunId,
        '--json'
      ])

      const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
      vi.spyOn(client, 'call').mockResolvedValue({
        id: 'status',
        ok: true,
        result: { capabilities: [] },
        _meta: { runtimeId: 'fixture-host' }
      })
      const explained = await explainOlderRuntimeRunRequired(
        client,
        new RuntimeClientError('run_required', 'Run required')
      )
      expect(explained).toBeInstanceOf(RuntimeClientError)
      const runCreateMessage = explained instanceof RuntimeClientError ? explained.message : ''
      expect(explained instanceof RuntimeClientError ? explained.code : '').toBe(
        'incompatible_runtime'
      )
      const runCreateCommand = extractBacktickCommand(runCreateMessage).replace(
        '<goal>',
        'ship fix'
      )
      const runCreateResult = spawnSync('/bin/sh', ['-c', runCreateCommand], { encoding: 'utf8' })
      expect(runCreateResult.status).toBe(0)
      expect(JSON.parse(runCreateResult.stdout)).toEqual([
        'orchestration',
        'run-create',
        '--objective',
        'ship fix',
        '--json'
      ])
    }
  )

  it.runIf(process.platform === 'win32')(
    'quotes executable paths with spaces for Windows shells in older-runtime hints',
    async () => {
      const windowsExe = 'C:\\Program Files\\Orca\\orca.exe'
      vi.stubEnv('ORCA_CLI_COMMAND', windowsExe)
      vi.stubEnv('ORCA_TERMINAL_WINDOWS_SHELL', 'powershell.exe')

      expect(extractBacktickCommand(olderRuntimeUnboundRunNext('run_1'))).toBe(
        "& 'C:\\Program Files\\Orca\\orca.exe' orchestration run-use --id run_1 --json"
      )

      const client = new RuntimeClient('C:\\temp\\orca-unused', 1_000, null, null)
      vi.spyOn(client, 'call').mockResolvedValue({
        id: 'status',
        ok: true,
        result: { capabilities: [] },
        _meta: { runtimeId: 'fixture-host' }
      })
      const explained = await explainOlderRuntimeRunRequired(
        client,
        new RuntimeClientError('run_required', 'Run required')
      )
      const runCreateMessage = explained instanceof RuntimeClientError ? explained.message : ''
      expect(extractBacktickCommand(runCreateMessage)).toBe(
        '& \'C:\\Program Files\\Orca\\orca.exe\' orchestration run-create --objective "<goal>" --json'
      )

      vi.stubEnv('ORCA_TERMINAL_WINDOWS_SHELL', 'cmd.exe')
      expect(extractBacktickCommand(olderRuntimeUnboundRunNext('run_1'))).toBe(
        '"C:\\Program Files\\Orca\\orca.exe" orchestration run-use --id run_1 --json'
      )
    }
  )
})
