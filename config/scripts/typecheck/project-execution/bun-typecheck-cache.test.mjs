import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createGitFixture } from '../../ci/main-push-lint/main-push-git-test-fixture.mjs'
import { prepareBunTypecheck } from './bun-typecheck-cache.mjs'

it('shares only the successful invocation’s bytes when two checks overlap in one worktree', () => {
  const fixture = createGitFixture()
  try {
    vi.stubEnv('CI', '')
    vi.stubEnv('ORCA_TYPECHECK_SHARED_CACHE', '1')
    const root = fixture.makeOrigin()
    const sibling = fixture.scratchFile('sibling')
    fixture.commit(
      root,
      {
        'config/.bun-version': '1.5.0',
        'tsconfig.json': '{}',
        'pnpm-lock.yaml': 'lockfileVersion: 9'
      },
      'fixture'
    )
    fixture.git(root, 'worktree', 'add', '--quiet', '--detach', sibling)
    const start = (cwd) => {
      const { args, finish } = prepareBunTypecheck('tsconfig.json', cwd, 4)
      const path = join(cwd, args.at(-1).replace(/\.tsbuildinfo$/, '.bun-check.tsbuildinfo'))
      return { path, finish }
    }
    const first = start(root)
    const second = start(root)
    writeFileSync(first.path, 'good')
    writeFileSync(second.path, 'failed')
    first.finish(true)
    second.finish(false)

    const restored = start(sibling)
    expect(readFileSync(restored.path, 'utf8')).toBe('good')
  } finally {
    fixture.cleanup()
    vi.unstubAllEnvs()
  }
})
