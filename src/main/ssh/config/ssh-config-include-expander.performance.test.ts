import fs, { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import { expandSshConfigIncludes } from './ssh-config-include-expander'

// #81484 resolved each wildcard match twice on every Add Host search.
it('resolves, stats and reads the root and two matches once each, plus one glob', async () => {
  const io = countIo()
  try {
    // Node glob probes each ancestor of the platform-specific temp directory.
    vi.mocked(fs.lstatSync).mockRestore()
    vi.mocked(fs.readdirSync).mockRestore()
    await expectIoAtScale(
      (size) => {
        const dir = mkdtempSync(join(tmpdir(), 'orca-include-'))
        writeFileSync(join(dir, 'config'), 'Include *.conf')
        writeFileSync(join(dir, 'a.conf'), 'Host a')
        writeFileSync(join(dir, 'b.conf'), 'Host b')
        for (let i = 0; i < size; i++) {
          writeFileSync(join(dir, String(i)), 'Host ignored')
        }
        return dir
      },
      (dir) => {
        expect(expandSshConfigIncludes(join(dir, 'config'))).toBe('Host a\nHost *\nHost b\nHost *')
      },
      {
        n: 5,
        ceiling: { fs: 10, rpc: 0, sql: 0 },
        io,
        cleanup: (dir) => rmSync(dir, { recursive: true, force: true })
      }
    )
  } finally {
    io.restore()
  }
})
