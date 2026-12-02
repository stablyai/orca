import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { RedactableSpan } from '../../../../../../shared/observability/redactor'
import { setActiveSink } from '../../../../../observability/tracer'
import { createLocalGitProvider } from '../../../../../providers/git/local-provider'
import type { RpcContext } from '../../../core'
import { GIT_STATUS_METHODS } from './git-status-methods'

it('traces only a recognized status origin from the request that starts the shared read', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'orca-status-origin-'))
  const spans: RedactableSpan[] = []
  const method = GIT_STATUS_METHODS.find((entry) => entry.name === 'git.status')!
  const provider = createLocalGitProvider()
  const runtime = {
    getRuntimeGitStatus: provider.getStatus
  } as RpcContext['runtime']
  const request = (extra: Record<string, unknown> = {}) =>
    method.handler(method.params.parse({ worktree: repo, includeLineStats: false, ...extra }), {
      runtime
    })
  const statusOrigins = () =>
    spans
      .filter((span) => span.name === 'git.exec' && span.attributes['git.subcommand'] === 'status')
      .map((span) => span.attributes['git.status_origin'])
  try {
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo })
    writeFileSync(join(repo, 'untracked.txt'), '')
    setActiveSink({
      push: (span) => spans.push(span as RedactableSpan),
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
