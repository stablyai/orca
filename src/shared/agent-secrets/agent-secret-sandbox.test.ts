import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildBubblewrapSandboxCommand,
  buildSeatbeltProfile,
  scanWorkspaceProtectedFilesSync
} from './agent-secret-sandbox'
import { DEFAULT_FILE_PROTECTION_RULES } from './file-protection-rules'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('agent-secret-sandbox (surgical mode)', () => {
  it('omits --unshare-pid by default and only includes it when isolatePid is true', () => {
    const surgical = buildBubblewrapSandboxCommand(
      ['claude'],
      [
        { path: '/home/u/.aws', isFile: false },
        { path: '/repo/.env.production', isFile: true }
      ]
    )
    expect(surgical.args).not.toContain('--unshare-pid')
    expect(surgical.args).toContain('--tmpfs')
    expect(surgical.args).toContain('/home/u/.aws')
    expect(surgical.args).toContain('--ro-bind')
    expect(surgical.args).toContain('/dev/null')
    expect(surgical.args).toContain('/repo/.env.production')

    const isolated = buildBubblewrapSandboxCommand(
      ['claude'],
      [{ path: '/home/u/.aws', isFile: false }],
      { isolatePid: true }
    )
    expect(isolated.args).toContain('--unshare-pid')
    expect(isolated.args).toContain('/proc')
  })

  it('builds Seatbelt profile with literal subpaths and optional regexes', () => {
    const profile = buildSeatbeltProfile(['/Users/u/.aws'], ['^/.*/\\.env\\.prod.*$'])
    expect(profile).toContain('(deny file-read* (subpath "/Users/u/.aws"))')
    expect(profile).toContain('(deny file-read* (regex #"^/.*/\\\\.env\\\\.prod.*$"))')
  })

  it('scans a workspace into hard vs soft-scrub buckets while skipping .env.example and node_modules', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-shield-scan-'))
    tempDirs.push(root)
    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await fs.mkdir(path.join(root, 'apps', 'api'), { recursive: true })
    await fs.mkdir(path.join(root, 'services', 'api', 'build'), { recursive: true })
    await fs.writeFile(path.join(root, 'apps', 'api', '.env'), 'SECRET=123456789\n')
    await fs.writeFile(path.join(root, 'apps', 'api', '.env.example'), 'SECRET=\n')
    await fs.writeFile(path.join(root, 'apps', 'api', '.env.production'), 'PROD_KEY=abcdef1234\n')
    await fs.writeFile(path.join(root, 'apps', 'api', 'client-secret.json'), '{}')
    await fs.writeFile(path.join(root, 'services', 'api', 'build', 'deploy.pem'), 'KEY')
    await fs.writeFile(path.join(root, 'node_modules', 'pkg', '.env.production'), 'IGNORED=1\n')

    const scan = scanWorkspaceProtectedFilesSync(root, DEFAULT_FILE_PROTECTION_RULES)
    const hardPaths = scan.hardEntries
      .map((e) => path.relative(root, e.path).replace(/\\/g, '/'))
      .sort()
    const softPaths = scan.softScrubFiles
      .map((p) => path.relative(root, p).replace(/\\/g, '/'))
      .sort()

    expect(hardPaths).toEqual([
      'apps/api/.env.production',
      'apps/api/client-secret.json',
      'services/api/build/deploy.pem'
    ])
    expect(softPaths).toEqual(['apps/api/.env'])
  })
})
