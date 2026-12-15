import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it, expect } from 'vitest'

// #69472 made ordinary CLI calls read package metadata even without a Bun installation.
it.skipIf(process.platform === 'win32').each(['darwin', 'linux'])(
  'skips version and marker probes on %s without a Bun runtime directory',
  (platform) => {
    const home = mkdtempSync(join(tmpdir(), 'orca-cli-'))
    try {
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
      const { stdout, stderr, status } = spawnSync('bash', ['-x', launcher, 'status'], {
        env: { HOME: home, PATH: process.env.PATH, ORCA_BACKGROUND_LAUNCH: '1' },
        encoding: 'utf8'
      })
      expect(status).toBe(0)
      expect(stdout.trim()).toBe('electron')
      expect(stderr).not.toContain(metadata)
      expect(stderr).not.toContain('.cli-enabled')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
)
