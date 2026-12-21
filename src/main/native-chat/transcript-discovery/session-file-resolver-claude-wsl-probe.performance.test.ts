// Perf contract for STA-31521 (follow-up to #74931):
// Fresh Claude launch transcript probes (cwdBucketOnly: true) on a Windows WSL UNC projects root
// must probe only the launch cwd's buckets via gated lstat and never walk every project folder.

import files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import {
  TEST_WSL_UNC_CLAUDE_CWD,
  TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
  createWslUncProjectsFsFixture
} from './session-file-resolver-claude-wsl-probe.test-fixture'

const fixture = vi.hoisted(() => ({ localProjectsRoot: '', failLstat: null }))

vi.mock('../transcript-filesystem/wsl-transcript-fs-access', async () => {
  const { createWslUncProjectsFsMock } =
    await import('./session-file-resolver-claude-wsl-probe.test-fixture')
  return {
    ...createWslUncProjectsFsMock(fixture),
    wslGatedStat: vi.fn(),
    wslGatedAccess: vi.fn()
  }
})

import { resolveSessionFilePath } from '../session-file-resolver'

it('probes only the cwd buckets on a WSL UNC projects root at N and 10N project folders (STA-31521)', async () => {
  Object.assign(fixture, createWslUncProjectsFsFixture())
  const io = countIo()
  try {
    await expectIoAtScale(
      async (size) => {
        const root = await files.mkdtemp(join(tmpdir(), 'claude-wsl-unc-probe-perf-'))
        const projectsRoot = join(root, 'projects')
        await files.mkdir(projectsRoot, { recursive: true })
        for (let i = 0; i < size; i++) {
          await files.mkdir(join(projectsRoot, `-home-alice-project-${i}`))
        }
        fixture.localProjectsRoot = projectsRoot
        return { root }
      },
      async () => {
        const hit = await resolveSessionFilePath('claude', '5cb2acdc-b8f7-42d0-a39f-296b59100b52', {
          claudeProjectsDir: TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
          cwd: TEST_WSL_UNC_CLAUDE_CWD,
          cwdBucketOnly: true
        })
        expect(hit).toBeNull()
      },
      {
        n: 20,
        // Two gated lstat misses (WSL-Linux-encoded and UNC-encoded cwd buckets), zero readdirs.
        ceiling: { fs: 2, rpc: 0, sql: 0 },
        io,
        cleanup: ({ root }) => files.rm(root, { recursive: true, force: true })
      }
    )
  } finally {
    io.restore()
  }
})
