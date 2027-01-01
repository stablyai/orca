import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it } from 'vitest'
import {
  agentExecutableStamp,
  agentModelCatalogInputStamp
} from './agent-model-catalog-input-stamp'

it('invalidates the catalog stamp when the runnable CLI behind a same-named directory changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-path-'))
  try {
    const command = 'fixture-agent'
    const windows = process.platform === 'win32'
    const fileName = windows ? `${command}.cmd` : command
    const firstBin = join(root, 'first')
    const secondBin = join(root, 'second')
    const executable = join(secondBin, fileName)
    await mkdir(join(firstBin, fileName), { recursive: true })
    await mkdir(secondBin)
    await writeFile(executable, windows ? '@echo v1\r\n' : '#!/bin/sh\necho v1\n', { mode: 0o755 })

    const input = { command, cwd: root, env: { PATH: [firstBin, secondBin].join(delimiter) } }
    const previous = await agentModelCatalogInputStamp(input)
    await writeFile(executable, windows ? '@echo v2-updated\r\n' : '#!/bin/sh\necho v2-updated\n')

    const updated = await agentModelCatalogInputStamp(input)
    expect(updated).not.toBe(previous)
    expect(updated).toBe(await agentModelCatalogInputStamp({ ...input, command: executable }))

    const scoped = {
      ...input,
      env: { ...input.env, OPENAI_API_KEY: 'fixture-value', OPENCODE_CONFIG_CONTENT: '{}' }
    }
    const stamp = await agentModelCatalogInputStamp(scoped)
    expect(stamp).toMatch(/^[0-9a-f]{64}$/)
    expect(
      await agentModelCatalogInputStamp({
        ...scoped,
        env: { ...scoped.env, OPENAI_API_KEY: 'changed-fixture' }
      })
    ).not.toBe(stamp)
    expect(
      await agentModelCatalogInputStamp({
        ...scoped,
        env: { ...scoped.env, OPENCODE_CONFIG_CONTENT: '{"disabled_providers":["openai"]}' }
      })
    ).not.toBe(stamp)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('resolves relative configFiles and credentialFiles against input.cwd', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-rel-files-'))
  try {
    const command = join(root, process.platform === 'win32' ? 'agent.cmd' : 'agent')
    const workspace = join(root, 'workspace')
    const configPath = join(workspace, 'config', 'settings.json')
    const credPath = join(workspace, 'creds', 'token.json')
    await mkdir(join(workspace, 'config'), { recursive: true })
    await mkdir(join(workspace, 'creds'), { recursive: true })
    await writeFile(command, '', { mode: 0o755 })
    await writeFile(configPath, '{"v":1}')
    await writeFile(credPath, '{"token":"a"}')

    const relativeStamp = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: ['./config/settings.json'],
      credentialFiles: ['./creds/token.json']
    })
    const absoluteStamp = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: [configPath],
      credentialFiles: [credPath]
    })
    expect(relativeStamp).toBe(absoluteStamp)

    await writeFile(configPath, '{"v":2}')
    const afterConfigEdit = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: ['./config/settings.json'],
      credentialFiles: ['./creds/token.json']
    })
    expect(afterConfigEdit).not.toBe(relativeStamp)

    await writeFile(credPath, '{"token":"b-updated"}')
    const afterCredEdit = await agentModelCatalogInputStamp({
      command,
      cwd: workspace,
      env: {},
      configFiles: ['./config/settings.json'],
      credentialFiles: ['./creds/token.json']
    })
    expect(afterCredEdit).not.toBe(afterConfigEdit)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('preserves the persisted 6-field stamp format by default and when installPackage inspection finds nothing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-legacy-stamp-'))
  try {
    const plain = join(root, 'plain-cli')
    await writeFile(plain, Buffer.alloc(8192, 0), { mode: 0o755 })
    const plainReal = await realpath(plain)
    const plainStat = await stat(plainReal)
    const expectedPlain = createHash('sha256')
      .update(
        JSON.stringify([
          [plainReal, plainStat.ino, plainStat.size, plainStat.ctimeMs, plainStat.mtimeMs],
          null,
          [],
          [],
          [],
          []
        ])
      )
      .digest('hex')

    expect(await agentModelCatalogInputStamp({ command: plain, cwd: root, env: {} })).toBe(
      expectedPlain
    )
    expect(
      await agentModelCatalogInputStamp({
        command: plain,
        cwd: root,
        env: {},
        inspectInstallPackage: true
      })
    ).toBe(expectedPlain)

    const pkgDir = join(root, 'node_modules', 'fixture-cli')
    await mkdir(pkgDir, { recursive: true })
    const cliJs = join(pkgDir, 'cli.js')
    const pkgJson = join(pkgDir, 'package.json')
    await writeFile(cliJs, '#!/usr/bin/env node\nconsole.log("v1")\n', { mode: 0o755 })
    await writeFile(pkgJson, '{"version":"1.0.0"}')
    const cliReal = await realpath(cliJs)
    const cliStat = await stat(cliReal)
    const expectedNpm = createHash('sha256')
      .update(
        JSON.stringify([
          [cliReal, cliStat.ino, cliStat.size, cliStat.ctimeMs, cliStat.mtimeMs],
          null,
          [],
          [],
          [],
          []
        ])
      )
      .digest('hex')

    expect(await agentModelCatalogInputStamp({ command: cliJs, cwd: root, env: {} })).toBe(
      expectedNpm
    )
    await writeFile(pkgJson, '{"version":"1.0.1"}')
    expect(await agentModelCatalogInputStamp({ command: cliJs, cwd: root, env: {} })).toBe(
      expectedNpm
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('invalidates the stamp when a wrapped binary, JS stub runtime, or owning package.json changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-wrapper-'))
  try {
    // 1. POSIX shell wrapper pointing to a separate packaged binary + package.json
    const libDir = join(root, 'usr', 'lib', 'pi-coding-agent')
    const binDir = join(root, 'usr', 'bin')
    await mkdir(libDir, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const wrappedBinary = join(libDir, 'pi')
    const libPackageJson = join(libDir, 'package.json')
    const shellWrapper = join(binDir, 'pi')
    await writeFile(wrappedBinary, 'binary-v1', { mode: 0o755 })
    await writeFile(libPackageJson, '{"version":"1.9.1"}')
    await writeFile(
      shellWrapper,
      `#!/bin/sh\nexport PI_SKIP_VERSION_CHECK=1\nexec "${wrappedBinary}" "$@"\n`,
      {
        mode: 0o755
      }
    )

    const beforeWrapperUpgrade = await agentModelCatalogInputStamp({
      command: shellWrapper,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    await writeFile(wrappedBinary, 'binary-v2-longer', { mode: 0o755 })
    const afterBinaryUpgrade = await agentModelCatalogInputStamp({
      command: shellWrapper,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    expect(afterBinaryUpgrade).not.toBe(beforeWrapperUpgrade)

    await writeFile(libPackageJson, '{"version":"1.10.0"}')
    const afterPkgUpgrade = await agentModelCatalogInputStamp({
      command: shellWrapper,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    expect(afterPkgUpgrade).not.toBe(afterBinaryUpgrade)

    // 2. pnpm/npm static 5-line JS stub (dist/bundle/cli.js -> ./cli-runtime.js + package.json)
    const pkgRoot = join(root, 'global', 'node_modules', 'pi-coding-agent')
    const bundleDir = join(pkgRoot, 'dist', 'bundle')
    await mkdir(bundleDir, { recursive: true })
    const cliStub = join(bundleDir, 'cli.js')
    const cliRuntime = join(bundleDir, 'cli-runtime.js')
    const pkgJson = join(pkgRoot, 'package.json')
    await writeFile(
      cliStub,
      '#!/usr/bin/env node\nimport { createRequire } from "node:module";\ncreateRequire(import.meta.url)("./cli-runtime.js");\n',
      { mode: 0o755 }
    )
    await writeFile(cliRuntime, 'console.log("v1")')
    await writeFile(pkgJson, '{"version":"1.9.1"}')

    const pnpmShim = join(root, 'pi-pnpm')
    await writeFile(
      pnpmShim,
      '#!/bin/sh\nexec node "$basedir/global/node_modules/pi-coding-agent/dist/bundle/cli.js" "$@"\n',
      { mode: 0o755 }
    )
    const beforeStubUpgrade = await agentModelCatalogInputStamp({
      command: pnpmShim,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    await writeFile(cliRuntime, 'console.log("v2-with-gpt-6.3-astra")')
    const afterRuntimeUpgrade = await agentModelCatalogInputStamp({
      command: pnpmShim,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    expect(afterRuntimeUpgrade).not.toBe(beforeStubUpgrade)

    await writeFile(pkgJson, '{"version":"1.10.0"}')
    const afterStubPkgUpgrade = await agentModelCatalogInputStamp({
      command: pnpmShim,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    expect(afterStubPkgUpgrade).not.toBe(afterRuntimeUpgrade)

    // 3. Windows .cmd shim (skips %dp0%\node.exe check and follows %dp0%\...\cli.js)
    const cmdShim = join(root, 'pi.cmd')
    await writeFile(
      cmdShim,
      '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (SET _prog=%dp0%\\node.exe)\r\n"%_prog%" "%dp0%\\global\\node_modules\\pi-coding-agent\\dist\\bundle\\cli.js" %*\r\n'
    )
    const beforeCmdUpgrade = await agentModelCatalogInputStamp({
      command: cmdShim,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    const beforeExec = await agentExecutableStamp({ command: cmdShim, cwd: root, env: {} })
    await writeFile(pkgJson, '{"version":"1.10.10"}')
    const afterCmdUpgrade = await agentModelCatalogInputStamp({
      command: cmdShim,
      cwd: root,
      env: {},
      inspectInstallPackage: true
    })
    expect(afterCmdUpgrade).not.toBe(beforeCmdUpgrade)
    const afterExec = await agentExecutableStamp({ command: cmdShim, cwd: root, env: {} })
    expect([beforeExec !== null, afterExec !== null, afterExec !== beforeExec]).toEqual([
      true,
      true,
      true
    ])
    await unlink(cmdShim)
    expect(await agentExecutableStamp({ command: cmdShim, cwd: root, env: {} })).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('omits missing config files but keeps an unknown stamp for unreadable ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-config-errors-'))
  try {
    const command = join(root, 'agent')
    await writeFile(command, '', { mode: 0o755 })
    const stamp = (configFiles: string[]) =>
      agentModelCatalogInputStamp({ command, cwd: root, env: {}, configFiles })

    const withoutConfig = await stamp([])
    expect(await stamp([join(root, 'missing.json')])).toBe(withoutConfig)

    const notDirectory = join(root, 'not-a-directory')
    await writeFile(notDirectory, 'fixture')
    expect(await stamp([join(notDirectory, 'config.json')])).toBe(withoutConfig)

    if (process.platform !== 'win32') {
      const loopA = join(root, 'loop-a')
      const loopB = join(root, 'loop-b')
      await symlink(loopB, loopA)
      await symlink(loopA, loopB)
      const unreadable = await stamp([loopA])
      expect(unreadable).not.toBe(withoutConfig)
      expect(await stamp([loopA])).toBe(unreadable)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
