import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildUnixCliLauncher, ensureDevLauncher } from './cli-dev-launcher'

describe.skipIf(process.platform === 'win32')('cli-dev-launcher POSIX shims', () => {
  let root = ''
  let cliEntry = ''

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'orca-cli-dev-launcher-'))
    const cliDir = path.join(root, 'out', 'cli')
    mkdirSync(cliDir, { recursive: true })
    cliEntry = path.join(cliDir, 'index.js')
    writeFileSync(
      cliEntry,
      'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), userData: process.env.ORCA_USER_DATA_PATH, cliCommand: process.env.ORCA_CLI_COMMAND, devInvocation: process.env.ORCA_DEV_CLI_INVOCATION }))'
    )
  })

  afterAll(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('pins distinct absolute ORCA_CLI_COMMAND paths and ORCA_DEV_CLI_INVOCATION=1 in orca-dev and orca, keeping $ literal', async () => {
    const marker = path.join(root, 'dev-launcher-injected')
    const userDataPath = path.join(root, `profile $EXPANDED $(touch ${marker}) it's`)

    const devShimPath = await ensureDevLauncher({
      platform: process.platform,
      userDataPath,
      execPath: process.execPath,
      cliEntryPath: cliEntry,
      commandName: 'orca-dev'
    })
    const expectedDevShim = path.join(userDataPath, 'cli', 'bin', 'orca-dev')
    const expectedAliasShim = path.join(userDataPath, 'cli', 'bin', 'orca')
    expect(devShimPath).toBe(expectedDevShim)

    const devBytes = readFileSync(expectedDevShim, 'utf8')
    const aliasBytes = readFileSync(expectedAliasShim, 'utf8')
    expect(devBytes).not.toBe(aliasBytes)
    expect(devBytes).not.toContain('$0')
    expect(aliasBytes).not.toContain('$0')

    for (const shimPath of [expectedDevShim, expectedAliasShim]) {
      const result = spawnSync('bash', [shimPath, 'status'], {
        env: {
          PATH: `${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
          EXPANDED: 'SHOULD_NOT_EXPAND',
          ORCA_CLI_COMMAND: '/Applications/Orca.app/Contents/Resources/bin/orca'
        },
        encoding: 'utf8'
      })
      expect(result.status).toBe(0)
      expect(existsSync(marker)).toBe(false)
      expect(JSON.parse(result.stdout)).toEqual({
        argv: ['status'],
        userData: userDataPath,
        cliCommand: shimPath,
        devInvocation: '1'
      })
    }
  })

  it('preserves NODE_OPTIONS in ORCA_NODE_OPTIONS before unsetting in headless node/bun launchers', () => {
    const inspectEntry = path.join(root, 'out', 'cli', 'inspect-node-opts.js')
    writeFileSync(
      inspectEntry,
      'process.stdout.write(JSON.stringify({ live: process.env.NODE_OPTIONS ?? null, stashed: process.env.ORCA_NODE_OPTIONS ?? null, repl: process.env.ORCA_NODE_REPL_EXTERNAL_MODULE ?? null }))'
    )
    const nodeLauncher = path.join(root, 'orca-node')
    writeFileSync(
      nodeLauncher,
      buildUnixCliLauncher(process.execPath, inspectEntry, root, 'node'),
      { mode: 0o755 }
    )
    const result = spawnSync('sh', [nodeLauncher, 'status'], {
      env: {
        PATH: `${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
        NODE_OPTIONS: '--require ./preload.js --max-old-space-size=1536',
        NODE_REPL_EXTERNAL_MODULE: './repl.js'
      },
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      live: null,
      stashed: '--require ./preload.js --max-old-space-size=1536',
      repl: './repl.js'
    })

    for (const runtime of ['bun-compiled', 'bun-aot'] as const) {
      const script = buildUnixCliLauncher(process.execPath, inspectEntry, root, runtime)
      expect(script).toContain('export ORCA_NODE_OPTIONS="${NODE_OPTIONS-}"')
      expect(script).toContain(
        'export ORCA_NODE_REPL_EXTERNAL_MODULE="${NODE_REPL_EXTERNAL_MODULE-}"'
      )
      expect(script.indexOf('export ORCA_NODE_OPTIONS=')).toBeLessThan(script.indexOf('unset '))
    }
  })
})
