import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import { claudeAutoMemoryInUse } from './claude-auto-memory-use'

// STA-34811 (#72280) listed every agent directory even when settings already chose memory.
it('checks only the checkout and settings when Claude memory is enabled', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-memory-')))
  const config = join(root, 'account')
  const io = countIo()
  try {
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', join(root, 'managed'))
    await mkdir(join(root, '.git'))
    await mkdir(config)
    await writeFile(join(config, 'settings.json'), '{"autoMemoryEnabled":true}')
    await expectIoAtScale(
      async (size) => {
        for (let i = 0; i < size; i++) {
          await mkdir(join(config, 'agent-memory', String(i)), { recursive: true })
        }
      },
      async () => {
        expect(await claudeAutoMemoryInUse(config, root)).toBe(true)
      },
      { n: 2, ceiling: { fs: 7, rpc: 0, sql: 0 }, io }
    )
  } finally {
    io.restore()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
