import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { orcadLaunchCommand } from '../../../../main/managed-server/install/orcad-remote-launch'
import { reexecSupervisorIntoSlot } from '../updates/serve-orcad-slot-reexec'
import { orcadServeProcessSpec } from './serve-orcad-launch'

const nodeSelection = {
  kind: 'orcad',
  runtime: '/runtimes/node-abc/bin/node',
  entry: '/slots/1.0.0/orcad-server.js',
  version: '1.0.0+abc'
} as const

const standaloneSelection = {
  kind: 'orcad',
  runtime: '/slots/1.0.0/orcad',
  entry: '',
  version: '1.0.0+abc'
} as const

describe('orcadServeProcessSpec', () => {
  it('runs a Node selection’s entry from its slot directory', () => {
    const spec = orcadServeProcessSpec(nodeSelection, {}, '/profile', {})
    expect(spec.program).toBe(nodeSelection.runtime)
    expect(spec.args?.[0]).toBe(nodeSelection.entry)
    expect(spec.cwd).toBe('/slots/1.0.0')
  })

  // #54917: the standalone tarball's launcher exports BUN_BE_BUN=1 for the CLI; passing the empty
  // entry or that variable through would run the compiled orcad as a plain Bun interpreter of ''.
  it('spawns a standalone selection without an entry argument or BUN_BE_BUN', () => {
    const spec = orcadServeProcessSpec(standaloneSelection, { port: '0' }, '/profile', {
      BUN_BE_BUN: '1'
    })
    expect(spec.program).toBe(standaloneSelection.runtime)
    expect(spec.args).not.toContain('')
    expect(spec.args).toContain('--port')
    expect(spec.cwd).toBe('/slots/1.0.0')
    expect(spec.env).not.toHaveProperty('BUN_BE_BUN')
  })

  it('sets ORCA_OS_CA_POLICY_SET=1 whenever stripped BUN_OPTIONS is non-empty or parent execArgv has a CA policy flag', () => {
    const withQuotedCa = orcadServeProcessSpec(standaloneSelection, {}, '/profile', {
      BUN_OPTIONS: '--use-bun""dled-ca'
    })
    expect(withQuotedCa.env).not.toHaveProperty('BUN_OPTIONS')
    expect(withQuotedCa.env?.ORCA_OS_CA_POLICY_SET).toBe('1')

    const withUnrelatedFlag = orcadServeProcessSpec(standaloneSelection, {}, '/profile', {
      BUN_OPTIONS: '--smol'
    })
    expect(withUnrelatedFlag.env).not.toHaveProperty('BUN_OPTIONS')
    expect(withUnrelatedFlag.env?.ORCA_OS_CA_POLICY_SET).toBe('1')

    const withEmpty = orcadServeProcessSpec(standaloneSelection, {}, '/profile', {
      BUN_OPTIONS: ''
    })
    expect(withEmpty.env).not.toHaveProperty('BUN_OPTIONS')
    expect(withEmpty.env?.ORCA_OS_CA_POLICY_SET).toBeUndefined()

    const prevExecArgv = [...process.execArgv]
    process.execArgv.push('--experimental-config-file=node.config.json')
    try {
      const fromParentExecArgv = orcadServeProcessSpec(nodeSelection, {}, '/profile', {})
      expect(fromParentExecArgv.env?.ORCA_OS_CA_POLICY_SET).toBe('1')
    } finally {
      process.execArgv.splice(0, process.execArgv.length, ...prevExecArgv)
    }
  })

  it('carries ORCA_OS_CA_POLICY_SET=1 through slot re-exec when BUN_OPTIONS is non-empty or execArgv sets CA policy', () => {
    const captured: NodeJS.ProcessEnv[] = []
    const slot = {
      kind: 'orcad' as const,
      slotDir: '/slots/2.0.0',
      runtime: '/slots/2.0.0/orcad',
      entry: '',
      version: '2.0.0+def',
      appVersion: '2.0.0',
      nodeSha256: null
    }
    reexecSupervisorIntoSlot({
      slot,
      baseAppRoot: '/app',
      argv: ['node', '/app/cli.js', 'serve'],
      execArgv: [],
      env: { BUN_OPTIONS: '--use-bun""dled-ca' },
      execve: (_file, _args, env) => {
        captured.push(env)
      }
    })
    reexecSupervisorIntoSlot({
      slot,
      baseAppRoot: '/app',
      argv: ['node', '/app/cli.js', 'serve'],
      execArgv: [],
      env: { BUN_OPTIONS: '--smol' },
      execve: (_file, _args, env) => {
        captured.push(env)
      }
    })
    reexecSupervisorIntoSlot({
      slot,
      baseAppRoot: '/app',
      argv: ['node', '/app/cli.js', 'serve'],
      execArgv: ['--experimental-config-file=custom.json'],
      env: {},
      execve: (_file, _args, env) => {
        captured.push(env)
      }
    })
    reexecSupervisorIntoSlot({
      slot,
      baseAppRoot: '/app',
      argv: ['node', '/app/cli.js', 'serve'],
      execArgv: [],
      env: {},
      execve: (_file, _args, env) => {
        captured.push(env)
      }
    })

    expect(captured[0]).not.toHaveProperty('BUN_OPTIONS')
    expect(captured[0]?.ORCA_OS_CA_POLICY_SET).toBe('1')
    expect(captured[1]).not.toHaveProperty('BUN_OPTIONS')
    expect(captured[1]?.ORCA_OS_CA_POLICY_SET).toBe('1')
    expect(captured[2]?.ORCA_OS_CA_POLICY_SET).toBe('1')
    expect(captured[3]).not.toHaveProperty('BUN_OPTIONS')
    expect(captured[3]?.ORCA_OS_CA_POLICY_SET).toBeUndefined()
  })

  it('sets ORCA_OS_CA_POLICY_SET=1 for any non-empty BUN_OPTIONS in remote SSH nohup and setsid launch commands', () => {
    const spec = {
      remoteInstallDir: '/remote/orca',
      activationRoot: '/remote/orca',
      fullVersion: '1.0.0+abc',
      userDataDir: '/remote/profile',
      nodePath: '/remote/node',
      bindHost: '127.0.0.1',
      port: 6768
    }
    const linuxHost = {
      relayPlatform: 'linux-x64' as const,
      os: 'linux' as const,
      arch: 'x64' as const,
      pathFlavor: 'posix' as const,
      commandDialect: 'posix' as const,
      pathSeparator: '/' as const,
      pathDelimiter: ':' as const
    }
    const nohupCmd = orcadLaunchCommand(linuxHost, spec, 'nohup')
    const setsidCmd = orcadLaunchCommand(linuxHost, spec, 'setsid')
    expect(nohupCmd).toContain('export ORCA_OS_CA_POLICY_SET=1')
    expect(setsidCmd).toContain('export ORCA_OS_CA_POLICY_SET=1')

    if (process.platform !== 'win32') {
      const snippetMatch =
        /\{ \[ -z "\$\{BUN_OPTIONS:-\}" \] \|\| export ORCA_OS_CA_POLICY_SET=1; \}/.exec(nohupCmd)
      expect(snippetMatch).not.toBeNull()
      expect(setsidCmd).toContain(snippetMatch![0])
      const probeSh = `${snippetMatch![0]} && unset BUN_BE_BUN BUN_OPTIONS && printf '%s|%s' "\${ORCA_OS_CA_POLICY_SET:-}" "\${BUN_OPTIONS:-}"`
      const withQuotedCa = execFileSync('/bin/sh', ['-c', probeSh], {
        env: { PATH: process.env.PATH, BUN_OPTIONS: '--use-bun""dled-ca' },
        encoding: 'utf8'
      })
      const withUnrelated = execFileSync('/bin/sh', ['-c', probeSh], {
        env: { PATH: process.env.PATH, BUN_OPTIONS: '--smol' },
        encoding: 'utf8'
      })
      const withEmpty = execFileSync('/bin/sh', ['-c', probeSh], {
        env: { PATH: process.env.PATH },
        encoding: 'utf8'
      })
      expect(withQuotedCa).toBe('1|')
      expect(withUnrelated).toBe('1|')
      expect(withEmpty).toBe('|')
    }
  })

  it('sets ORCA_OS_CA_POLICY_SET=1 for any non-empty NODE_OPTIONS or BUN_OPTIONS in the standalone artifact launcher', () => {
    if (process.platform === 'win32') {
      return
    }
    const scriptSource = readFileSync(
      resolve(
        __dirname,
        '../../../../../config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs'
      ),
      'utf8'
    )
    const blockMatch =
      /if \[ -n "\\\$\{NODE_OPTIONS:-\}" \] \|\| \[ -n "\\\$\{BUN_OPTIONS:-\}" \]; then[\s\S]*?unset [^\n]+/.exec(
        scriptSource
      )
    expect(blockMatch).not.toBeNull()
    const snippet = blockMatch![0].replaceAll('\\$', '$')
    const probeSh = `${snippet}\nprintf '%s|%s|%s' "\${ORCA_OS_CA_POLICY_SET:-}" "\${NODE_OPTIONS:-}" "\${BUN_OPTIONS:-}"`
    const quotedNode = execFileSync('/bin/sh', ['-c', probeSh], {
      env: { PATH: process.env.PATH, NODE_OPTIONS: '--use-bun""dled-ca' },
      encoding: 'utf8'
    })
    const unrelatedNode = execFileSync('/bin/sh', ['-c', probeSh], {
      env: { PATH: process.env.PATH, NODE_OPTIONS: '--max-old-space-size=512' },
      encoding: 'utf8'
    })
    const unrelatedBun = execFileSync('/bin/sh', ['-c', probeSh], {
      env: { PATH: process.env.PATH, BUN_OPTIONS: '--smol' },
      encoding: 'utf8'
    })
    const emptyBoth = execFileSync('/bin/sh', ['-c', probeSh], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8'
    })
    expect(quotedNode).toBe('1||')
    expect(unrelatedNode).toBe('1||')
    expect(unrelatedBun).toBe('1||')
    expect(emptyBoth).toBe('||')
  })
})
