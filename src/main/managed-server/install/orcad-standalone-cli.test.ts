import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { hasCompleteNodeCli } from '../../../shared/remote-runtime/serve-supervisor/orcad-node-cli'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { installOrcadBundle } from './orcad-remote-install'

it.skipIf(process.platform !== 'linux')(
  'repairs standalone CLI files before reusing a complete local slot',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-standalone-cli-'))
    try {
      const source = join(root, 'source')
      const version = '0.1.0+111111111111'
      const slot = join(root, '.orca-remote', `orcad-${version}`)
      const host = getRemoteHostPlatform('linux-x64')
      const stage = () =>
        installOrcadBundle(
          {
            host,
            conn: createLocalOrcadHostTransport(),
            localOrcadDir: source,
            target: 'linux-x64-glibc',
            nodeRuntimeArchive: () => Promise.reject(new Error('unexpected Node archive')),
            requiredArtifacts: ['.version', 'orcad'],
            skipExecutableChmod: true
          },
          version,
          slot
        )
      await mkdir(join(source, 'out/cli'), { recursive: true })
      await writeFile(join(source, 'orcad'), 'legacy', { mode: 0o755 })
      expect(await stage()).toBe('uploaded')
      expect(await stage()).toBe('reused')
      expect(await hasCompleteNodeCli(slot, true)).toBe(true)
      const hash = createHash('sha256').update('complete').digest('hex')
      for (const file of ['index.js', 'cli-main.js', 'cli-mcp.js']) {
        await writeFile(join(source, 'out/cli', file), 'complete')
      }
      await writeFile(
        join(source, 'out/package.json'),
        JSON.stringify({ cliEntrySha256: hash, cliMainSha256: hash, cliMcpSha256: hash })
      )
      expect(await stage()).toBe('uploaded')
      for (const file of ['index.js', 'cli-main.js', 'cli-mcp.js']) {
        await writeFile(join(slot, 'out/cli', file), '')
        expect(await hasCompleteNodeCli(slot, true)).toBe(false)
        expect(await stage()).toBe('uploaded')
        expect(await hasCompleteNodeCli(slot, true)).toBe(true)
        expect(await stage()).toBe('reused')
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
