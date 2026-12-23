import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import { readAgentMcpServerNames } from './agent-mcp-config-read'

// STA-33343 (#73886) added a second filesystem pass to every OpenCode launch and list.
it.each([
  { state: 'absent', fs: 17 },
  { state: 'present', fs: 12 }
])(
  'shares the OpenCode identity and publication probes for $state defaults',
  async ({ state, fs }) => {
    const homeDir = mkdtempSync(join(tmpdir(), 'orca-mcp-'))
    const projectPath = join(homeDir, 'project')
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          for (const dir of [
            projectPath,
            join(projectPath, '.opencode'),
            join(homeDir, '.config', 'opencode')
          ]) {
            mkdirSync(dir, { recursive: true })
            if (state === 'present') {
              writeFileSync(join(dir, 'opencode.json'), '{}')
              writeFileSync(join(dir, 'opencode.jsonc'), '{}')
            }
          }
          for (let i = 0; i < size; i++) {
            writeFileSync(join(projectPath, String(i)), '')
          }
        },
        async () => {
          const config = await readAgentMcpServerNames(
            'opencode',
            { homeDir, env: {}, platform: process.platform },
            { projectPath }
          )
          expect(config.names).toEqual([])
        },
        { n: 2, io, ceiling: { fs, rpc: 0, sql: 0 } }
      )
    } finally {
      io.restore()
      rmSync(homeDir, { recursive: true, force: true })
    }
  }
)
