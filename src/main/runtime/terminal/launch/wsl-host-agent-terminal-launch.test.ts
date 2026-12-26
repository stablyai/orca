import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resolveWslHostAgentResumeInputs } from './wsl-host-agent-terminal-launch'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-wsl-launch-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

it.skipIf(process.platform === 'win32')(
  'refuses OpenCode 2 when Windows has the only copy, under its plain name',
  async () => {
    const windows = join(root, 'c')
    const distro = join(root, 'bin')
    for (const dir of [windows, distro]) {
      await mkdir(dir)
      await writeFile(join(dir, 'opencode'), '#!/bin/sh\n', { mode: 0o755 })
    }
    const inputs = { agent: 'opencode2', cmdOverrides: {}, platform: 'linux' } as const
    const resume = (path: string) =>
      resolveWslHostAgentResumeInputs(inputs, path, {
        isWslHost: true,
        mounts: [windows],
        homePath: root
      })

    expect(() => resume(windows)).toThrow('installed only on Windows')
    // The distro's plain `opencode` may be 1.x, so the launch stays as it was.
    expect(resume(`${windows}:${distro}`)).toBe(inputs)
  }
)
