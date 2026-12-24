import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'

describe.skipIf(process.platform === 'win32').each(['darwin', 'linux'])(
  '%s packaged CLI',
  (platform) => {
    function fixture() {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cli-')))
      onTestFinished(() => rmSync(home, { recursive: true, force: true }))
      const mac = platform === 'darwin'
      const app = join(home, 'Orca.app', 'Contents')
      const resources = join(app, mac ? 'Resources' : 'resources')
      const name = mac ? 'orca' : 'orca-ide'
      const launcher = join(resources, 'bin', name)
      const electron = join(app, mac ? 'MacOS/Orca' : 'orca-ide')
      const metadata = join(resources, 'app.asar.unpacked/out/package.json')
      for (const file of [launcher, electron, metadata]) {
        mkdirSync(dirname(file), { recursive: true })
      }
      copyFileSync(`resources/${platform}/bin/${name}`, launcher)
      writeFileSync(electron, '#!/bin/sh\necho electron\n', { mode: 0o755 })
      writeFileSync(metadata, '{"version":"1.2.3"}\n')
      const custom = join(home, 'custom profile')
      const config = join(home, mac ? 'Library/Application Support' : '.config')
      const run = () =>
        spawnSync('bash', ['-x', launcher, 'status'], {
          env: {
            HOME: home,
            PATH: process.env.PATH,
            ORCA_USER_DATA_PATH: custom,
            ORCA_BACKGROUND_LAUNCH: '1'
          },
          encoding: 'utf8'
        })
      return { resources, metadata, custom, config, run }
    }

    // #69472 made ordinary CLI calls read package metadata even without a Bun installation.
    it('skips version and marker probes without a Bun runtime directory', () => {
      const { metadata, run } = fixture()
      const { stdout, stderr, status } = run()
      expect(status).toBe(0)
      expect(stdout.trim()).toBe('electron')
      expect(stderr).not.toContain(metadata)
      expect(stderr).not.toContain('.cli-enabled')
    })

    function install(profile, output) {
      const runtime = join(profile, 'runtime/bun-aot/1.2.3')
      mkdirSync(runtime, { recursive: true })
      writeFileSync(join(runtime, '.cli-enabled'), '1\n')
      writeFileSync(join(runtime, 'orca-runtime'), `#!/bin/sh\necho "${output}"\n`, { mode: 0o755 })
      writeFileSync(join(runtime, 'orca-runtime.libsqlite3.dylib'), '')
    }

    it('reads the version once and falls back to the capital-Orca runtime', () => {
      const { custom, config, run } = fixture()
      mkdirSync(join(custom, 'runtime/bun-aot'), { recursive: true })
      install(join(config, 'Orca'), '$@')
      const { stdout, stderr, status } = run()
      expect(status).toBe(0)
      expect(stdout.trim()).toBe('--orca-internal-child cli status')
      expect(stderr.match(/read_packaged_version /g)).toHaveLength(1)
    })

    it('avoids default directory probes when the custom runtime works', () => {
      const { custom, run } = fixture()
      install(custom, 'custom')
      const { stdout, stderr } = run()
      expect(stdout.trim()).toBe('custom')
      expect(stderr.match(/ -d .*\/runtime\/bun-aot/g)).toHaveLength(1)
    })

    // #70680: the runtime lives in the profile and cannot locate the app's resources itself.
    it('names the app root for the runtime', () => {
      const { resources, custom, run } = fixture()
      install(custom, '$ORCA_CLI_APP_ROOT')
      expect(run().stdout.trim()).toBe(join(resources, 'app.asar.unpacked'))
    })

    it('keeps platform precedence when the default profiles are distinct', ({ skip }) => {
      const { config, run } = fixture()
      install(join(config, 'orca'), 'lower')
      if (existsSync(join(config, 'Orca'))) {
        skip()
      }
      install(join(config, 'Orca'), 'upper')
      expect(run().stdout.trim()).toBe(platform === 'darwin' ? 'upper' : 'lower')
    })

    it('prefers the bundled runtime over a downloaded copy when .cli-enabled is present', () => {
      const { resources, custom, run } = fixture()
      const bundled = join(resources, 'runtime/bun-aot/orca-runtime')
      mkdirSync(dirname(bundled), { recursive: true })
      writeFileSync(bundled, '#!/bin/sh\necho "bundled"\n', { mode: 0o755 })
      writeFileSync(`${bundled}.libsqlite3.dylib`, '')
      // Without .cli-enabled, bundled runtime must stay dormant on Electron.
      expect(run().stdout.trim()).toBe('electron')
      const markerDir = join(custom, 'runtime/bun-aot/1.2.3')
      mkdirSync(markerDir, { recursive: true })
      writeFileSync(join(markerDir, '.cli-enabled'), '1\n')
      expect(run().stdout.trim()).toBe('bundled')
      // Even when a downloaded binary also exists, prefer the bundled signed copy.
      writeFileSync(join(markerDir, 'orca-runtime'), '#!/bin/sh\necho "downloaded"\n', {
        mode: 0o755
      })
      expect(run().stdout.trim()).toBe('bundled')
    })
  }
)
