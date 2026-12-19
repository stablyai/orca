import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installServeService, type ServeServiceDeps } from './serve-service'

const tempRoots: string[] = []

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-serve-launchd-'))
  tempRoots.push(root)
  return root
}

function writeExecutable(filePath: string, content = '#!/bin/sh\nexit 0\n'): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, { mode: 0o755 })
  chmodSync(filePath, 0o755)
}

function createPackagedApp(
  appPath: string,
  options: {
    withElectron?: boolean
    executableElectron?: boolean
    withCliEntry?: boolean
  } = {}
): { launcherPath: string; electronPath: string; cliEntryPath: string } {
  const { withElectron = true, executableElectron = true, withCliEntry = true } = options
  const launcherPath = join(appPath, 'Contents', 'Resources', 'bin', 'orca')
  const electronPath = join(appPath, 'Contents', 'MacOS', 'Orca')
  const cliEntryPath = join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'out',
    'cli',
    'index.js'
  )

  writeExecutable(launcherPath, '#!/usr/bin/env bash\nexit 0\n')
  if (withElectron) {
    mkdirSync(dirname(electronPath), { recursive: true })
    writeFileSync(electronPath, '#!/bin/sh\nexit 0\n', {
      mode: executableElectron ? 0o755 : 0o644
    })
    chmodSync(electronPath, executableElectron ? 0o755 : 0o644)
  }
  if (withCliEntry) {
    mkdirSync(dirname(cliEntryPath), { recursive: true })
    writeFileSync(cliEntryPath, 'export {}\n', { mode: 0o644 })
  }

  return { launcherPath, electronPath, cliEntryPath }
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')
}

function parseProgramArguments(plist: string): string[] {
  const block = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1]
  expect(block).toBeDefined()
  return Array.from((block ?? '').matchAll(/<string>([^<]*)<\/string>/g), (match) =>
    unescapeXml(match[1])
  )
}

function parseEnvironmentVariables(plist: string): Record<string, string> {
  const block = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(plist)?.[1]
  expect(block).toBeDefined()
  const entries: Record<string, string> = {}
  for (const match of (block ?? '').matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) {
    entries[unescapeXml(match[1])] = unescapeXml(match[2])
  }
  return entries
}

function makeDeps(root: string, overrides: Partial<ServeServiceDeps> = {}): ServeServiceDeps {
  return {
    platform: 'darwin',
    homeDir: join(root, 'home'),
    uid: 501,
    env: {
      PATH: ['/usr/bin', '/bin'].join(delimiter),
      ORCA_USER_DATA_PATH: join(root, 'user-data')
    },
    run: async () => ({ code: 1, out: '' }),
    ...overrides
  }
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

describe.skipIf(process.platform === 'win32')('macOS LaunchAgent direct Orca binary launch', () => {
  it('unwraps a PATH-discovered symlink to a packaged Orca.app launcher', async () => {
    const root = makeTempRoot()
    const appPath = join(root, 'Applications', 'Orca.app')
    const { launcherPath, electronPath, cliEntryPath } = createPackagedApp(appPath)
    const pathBin = join(root, 'usr', 'local', 'bin')
    mkdirSync(pathBin, { recursive: true })
    symlinkSync(launcherPath, join(pathBin, 'orca'))

    const userDataPath = join(root, 'user-data')
    const result = await installServeService(
      { command: null, dryRun: true },
      makeDeps(root, {
        env: {
          PATH: [pathBin, '/usr/bin', '/bin'].join(delimiter),
          ORCA_USER_DATA_PATH: userDataPath
        }
      })
    )

    const content = String(result.content)
    const argv = parseProgramArguments(content)
    const env = parseEnvironmentVariables(content)

    expect(argv).toEqual([electronPath, cliEntryPath, 'serve', '--supervise', '--no-pairing'])
    expect(content).not.toContain('Resources/bin/orca')
    expect(env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      PATH: [pathBin, '/usr/bin', '/bin'].join(delimiter),
      ORCA_USER_DATA_PATH: userDataPath
    })
  })

  it('unwraps explicit --command, multi-hop symlinks, symlinked parent dirs, and bundle paths with spaces', async () => {
    const root = makeTempRoot()
    const appPath = join(root, 'Apps & Tools', 'Orca Beta.app')
    const { launcherPath, electronPath, cliEntryPath } = createPackagedApp(appPath)

    const directResult = await installServeService(
      { command: launcherPath, dryRun: true },
      makeDeps(root)
    )
    const directContent = String(directResult.content)
    expect(directContent).toContain('Apps &amp; Tools/Orca Beta.app/Contents/MacOS/Orca')
    expect(parseProgramArguments(directContent)).toEqual([
      electronPath,
      cliEntryPath,
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(parseEnvironmentVariables(directContent).ELECTRON_RUN_AS_NODE).toBe('1')

    const hopDir = join(root, 'hops')
    mkdirSync(hopDir, { recursive: true })
    const hop2 = join(hopDir, 'orca-hop-2')
    const hop1 = join(hopDir, 'orca-hop-1')
    symlinkSync(launcherPath, hop2)
    symlinkSync('./orca-hop-2', hop1)

    const multiHopResult = await installServeService(
      { command: hop1, dryRun: true },
      makeDeps(root)
    )
    expect(parseProgramArguments(String(multiHopResult.content)).slice(0, 2)).toEqual([
      electronPath,
      cliEntryPath
    ])
    expect(parseEnvironmentVariables(String(multiHopResult.content)).ELECTRON_RUN_AS_NODE).toBe('1')

    const symlinkedBinDir = join(root, 'orca-bin-dir')
    symlinkSync(dirname(launcherPath), symlinkedBinDir)
    const parentSymlinkResult = await installServeService(
      { command: join(symlinkedBinDir, 'orca'), dryRun: true },
      makeDeps(root)
    )
    const parentArgv = parseProgramArguments(String(parentSymlinkResult.content))
    expect(parentArgv[0].endsWith('/Apps & Tools/Orca Beta.app/Contents/MacOS/Orca')).toBe(true)
    expect(
      parentArgv[1].endsWith(
        '/Apps & Tools/Orca Beta.app/Contents/Resources/app.asar.unpacked/out/cli/index.js'
      )
    ).toBe(true)
    expect(
      parseEnvironmentVariables(String(parentSymlinkResult.content)).ELECTRON_RUN_AS_NODE
    ).toBe('1')
  })

  it('preserves a stable symlinked .app bundle path instead of dereferencing into a versioned directory', async () => {
    const root = makeTempRoot()
    const versionedApp = join(root, 'versioned', '1.4.312', 'Orca.app')
    createPackagedApp(versionedApp)

    const stableDir = join(root, 'stable')
    mkdirSync(stableDir, { recursive: true })
    const stableApp = join(stableDir, 'Orca.app')
    symlinkSync(versionedApp, stableApp)

    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    symlinkSync(join(stableApp, 'Contents', 'Resources', 'bin', 'orca'), join(binDir, 'orca'))

    const result = await installServeService(
      { command: null, dryRun: true },
      makeDeps(root, {
        env: {
          PATH: [binDir, '/usr/bin', '/bin'].join(delimiter),
          ORCA_USER_DATA_PATH: join(root, 'user-data')
        }
      })
    )

    const content = String(result.content)
    expect(parseProgramArguments(content)).toEqual([
      join(stableApp, 'Contents', 'MacOS', 'Orca'),
      join(stableApp, 'Contents', 'Resources', 'app.asar.unpacked', 'out', 'cli', 'index.js'),
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(content).not.toContain('versioned/1.4.312')
    expect(parseEnvironmentVariables(content).ELECTRON_RUN_AS_NODE).toBe('1')
  })

  it('preserves a stable symlinked .app bundle when invoked through a symlinked parent directory', async () => {
    const root = makeTempRoot()
    const versionedApp = join(root, 'versioned', '1.4.312', 'Orca.app')
    createPackagedApp(versionedApp)

    const stableDir = join(root, 'stable')
    mkdirSync(stableDir, { recursive: true })
    const stableApp = join(stableDir, 'Orca.app')
    symlinkSync(versionedApp, stableApp)

    const toolsBin = join(root, 'tools', 'cli-bin')
    mkdirSync(dirname(toolsBin), { recursive: true })
    symlinkSync(join(stableApp, 'Contents', 'Resources', 'bin'), toolsBin)

    const result = await installServeService(
      { command: join(toolsBin, 'orca'), dryRun: true },
      makeDeps(root)
    )

    const content = String(result.content)
    expect(parseProgramArguments(content)).toEqual([
      join(stableDir, 'Orca.app', 'Contents', 'MacOS', 'Orca'),
      join(
        stableDir,
        'Orca.app',
        'Contents',
        'Resources',
        'app.asar.unpacked',
        'out',
        'cli',
        'index.js'
      ),
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(content).not.toContain('versioned/1.4.312')
    expect(parseEnvironmentVariables(content).ELECTRON_RUN_AS_NODE).toBe('1')
  })

  it('keeps custom --command wrappers verbatim without ELECTRON_RUN_AS_NODE', async () => {
    const root = makeTempRoot()
    const customWrapper = join(root, 'bin', 'custom-signed-wrapper')
    writeExecutable(customWrapper)

    const result = await installServeService(
      { command: customWrapper, dryRun: true },
      makeDeps(root)
    )

    const content = String(result.content)
    expect(parseProgramArguments(content)).toEqual([
      customWrapper,
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(parseEnvironmentVariables(content).ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('falls back to the launcher path when the packaged bundle is incomplete', async () => {
    const root = makeTempRoot()
    const cases = [
      createPackagedApp(join(root, 'missing-electron', 'Orca.app'), { withElectron: false }),
      createPackagedApp(join(root, 'non-exec-electron', 'Orca.app'), {
        withElectron: true,
        executableElectron: false
      }),
      createPackagedApp(join(root, 'missing-cli', 'Orca.app'), { withCliEntry: false })
    ]

    for (const { launcherPath } of cases) {
      const result = await installServeService(
        { command: launcherPath, dryRun: true },
        makeDeps(root)
      )
      const content = String(result.content)
      expect(parseProgramArguments(content)).toEqual([
        launcherPath,
        'serve',
        '--supervise',
        '--no-pairing'
      ])
      expect(parseEnvironmentVariables(content).ELECTRON_RUN_AS_NODE).toBeUndefined()
    }
  })

  it('does not unwrap into a version-scoped .app bundle inside userData', async () => {
    const root = makeTempRoot()
    const userDataPath = join(root, 'user-data')
    const scopedApp = join(userDataPath, 'versions', '1.4.312', 'Orca.app')
    const { launcherPath } = createPackagedApp(scopedApp)

    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const stableSymlink = join(binDir, 'orca')
    symlinkSync(launcherPath, stableSymlink)

    const result = await installServeService(
      { command: null, dryRun: true },
      makeDeps(root, {
        env: {
          PATH: [binDir, '/usr/bin', '/bin'].join(delimiter),
          ORCA_USER_DATA_PATH: userDataPath
        }
      })
    )

    const content = String(result.content)
    expect(parseProgramArguments(content)).toEqual([
      stableSymlink,
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(parseEnvironmentVariables(content).ELECTRON_RUN_AS_NODE).toBeUndefined()

    const parentLink = join(root, 'scoped-bin-link')
    symlinkSync(dirname(launcherPath), parentLink)
    const parentResult = await installServeService(
      { command: join(parentLink, 'orca'), dryRun: true },
      makeDeps(root, {
        env: {
          PATH: ['/usr/bin', '/bin'].join(delimiter),
          ORCA_USER_DATA_PATH: userDataPath
        }
      })
    )
    const parentContent = String(parentResult.content)
    expect(parseProgramArguments(parentContent)).toEqual([
      join(parentLink, 'orca'),
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(parseEnvironmentVariables(parentContent).ELECTRON_RUN_AS_NODE).toBeUndefined()

    const stableDir = join(root, 'stable-to-user-data')
    mkdirSync(stableDir, { recursive: true })
    const stableAppLink = join(stableDir, 'Orca.app')
    symlinkSync(scopedApp, stableAppLink)
    const stableAppLauncher = join(stableAppLink, 'Contents', 'Resources', 'bin', 'orca')
    const stableAppResult = await installServeService(
      { command: stableAppLauncher, dryRun: true },
      makeDeps(root, {
        env: {
          PATH: ['/usr/bin', '/bin'].join(delimiter),
          ORCA_USER_DATA_PATH: userDataPath
        }
      })
    )
    const stableAppContent = String(stableAppResult.content)
    expect(parseProgramArguments(stableAppContent)).toEqual([
      stableAppLauncher,
      'serve',
      '--supervise',
      '--no-pairing'
    ])
    expect(parseEnvironmentVariables(stableAppContent).ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('leaves Linux systemd units untouched without unwrapping .app paths or adding ELECTRON_RUN_AS_NODE', async () => {
    const root = makeTempRoot()
    const appPath = join(root, 'Applications', 'Orca.app')
    const { launcherPath } = createPackagedApp(appPath)

    const result = await installServeService(
      { command: launcherPath, dryRun: true },
      makeDeps(root, { platform: 'linux' })
    )

    const content = String(result.content)
    expect(result.manager).toBe('systemd')
    expect(content).toContain(`ExecStart=${launcherPath} serve --supervise --no-pairing`)
    expect(content).not.toContain('ELECTRON_RUN_AS_NODE')
  })
})
