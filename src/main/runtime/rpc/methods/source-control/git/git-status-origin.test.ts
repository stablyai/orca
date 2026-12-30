import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { isRecord } from '#shared/validation/record'
import { setActiveSink } from '../../../../../observability/tracer'
import { createLocalGitProvider } from '../../../../../providers/git/local-provider'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { GIT_STATUS_METHODS } from './git-status-methods'

it('traces only a recognized status origin from the request that starts the shared read', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'orca-status-origin-'))
  const spans: unknown[] = []
  const method = GIT_STATUS_METHODS.find((entry) => entry.name === 'git.status')!
  const provider = createLocalGitProvider()
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'getRuntimeGitStatus').mockImplementation(provider.getStatus)
  const request = (extra: Record<string, unknown> = {}) =>
    method.handler(method.params.parse({ worktree: repo, includeLineStats: false, ...extra }), {
      runtime
    })
  const statusOrigins = () =>
    spans.flatMap((span) =>
      isRecord(span) &&
      span.name === 'git.exec' &&
      isRecord(span.attributes) &&
      span.attributes['git.subcommand'] === 'status'
        ? [span.attributes['git.status_origin']]
        : []
    )
  try {
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo })
    writeFileSync(join(repo, 'untracked.txt'), '')
    setActiveSink({
      push: (span) => spans.push(span),
      flush() {},
      close() {}
    })

    const [first, second] = await Promise.all([
      request({ origin: 'worktree-activity' }),
      request({ origin: 'checks-panel' })
    ])
    expect(first.entries).toMatchObject([{ area: 'untracked', path: 'untracked.txt' }])
    expect(second).toEqual(first)
    expect(statusOrigins()).toEqual(['worktree-activity'])

    await request({ origin: '/private/worktree-name' })
    await request()
    expect(statusOrigins()).toEqual(['worktree-activity', undefined, undefined])
    expect(JSON.stringify(spans)).not.toContain('/private/worktree-name')
  } finally {
    setActiveSink(null)
    rmSync(repo, { recursive: true, force: true })
  }
})
