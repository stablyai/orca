import fs, { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import { writeOpenCodeTuiPlugin } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'

// #76864 checked ownership and then opened both unchanged plugins a second time.
it('reads each current plugin once regardless of the number of copies', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'orca-refresh-'))
  const source = '// ORCA_AGENT_HOOK_PORT'
  const refresh = (dir: string) =>
    writeOpenCodeTuiPlugin(dir, 'status.js', source, 'overlay', {
      read: (p) => fs.readFileSync(p, 'utf8'),
      marker: 'ORCA_AGENT_HOOK_PORT'
    })
  const seed = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const dir = join(root.path, String(i))
      mkdirSync(join(dir, 'status-tui'), { recursive: true })
      writeFileSync(join(dir, 'status.js'), source)
      writeFileSync(join(dir, 'status-tui', 'tui.js'), source)
      return dir
    })
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      (n) => {
        const folders = seed(n)
        const before = io.read()
        folders.forEach(refresh)
        expect(io.delta(before).fs).toBe(n === 100 ? 200 : 2000)
        return folders[0]
      },
      refresh,
      { n: 100, io, ceiling: { fs: 2, sql: 0, rpc: 0 } }
    )
  } finally {
    io.restore()
    vi.useRealTimers()
  }
})
