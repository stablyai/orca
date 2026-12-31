import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { mergePR } from './merge-pr'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', { spy: true })

const SHA = 'a'.repeat(40)

async function pressMerge(
  pr: { base: string; stackBase?: string; movesTo?: string },
  shownBase?: string
) {
  const merges: string[] = []
  let reads = 0
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const call = args.join(' ')
    if (/merge-async|^pr merge /.test(call)) {
      merges.push(call)
      return { stdout: JSON.stringify({ status: 'merged' }), stderr: '' }
    }
    if (!(args.find((arg) => arg.includes('repos/')) ?? '').endsWith('pulls/7')) {
      throw new Error('not answered')
    }
    const base = (ref: string) => ({ ref, sha: 'b'.repeat(40) })
    const answer = {
      number: 7,
      title: 'Second step',
      state: 'open',
      html_url: 'https://github.com/acme/widgets/pull/7',
      updated_at: '2026-12-30T10:00:00Z',
      base: base((reads++ && pr.movesTo) || pr.base),
      head: { ref: 'feature-2', sha: SHA },
      ...(pr.stackBase
        ? { stack: { number: 3, position: 2, size: 2, base: base(pr.stackBase) } }
        : {})
    }
    const head = args.includes('--include') ? 'HTTP/2.0 200 OK\r\n\r\n' : ''
    return { stdout: head + JSON.stringify(answer), stderr: '' }
  })
  const repo = { owner: 'acme', repo: 'widgets', host: 'github.com' }
  const result = await mergePR('/repo', 7, 'squash', null, repo, {
    headSha: SHA,
    baseRefName: shownBase
  })
  return { merged: merges.length, result }
}

it('merges only into the branch the caller showed, however that branch is written', async () => {
  for (const shown of ['release/1', 'refs/heads/release/1', 'acme:release/1', undefined]) {
    expect(await pressMerge({ base: 'release/1' }, shown)).toEqual({
      merged: 1,
      result: { ok: true }
    })
  }
  expect(await pressMerge({ base: 'main' }, 'release/1')).toEqual({
    merged: 0,
    result: { ok: false, error: expect.stringContaining('now merges into another branch') }
  })
  expect(await pressMerge({ base: 'release/1', movesTo: 'main' }, 'release/1')).toEqual({
    merged: 0,
    result: { ok: false, error: expect.stringContaining('now merges into another branch') }
  })
  expect(await pressMerge({ base: 'feature-1', stackBase: 'main' }, 'feature-1')).toEqual({
    merged: 0,
    result: { ok: false, error: expect.stringContaining('stack that merges into another branch') }
  })
  const stack = await pressMerge({ base: 'feature-1', stackBase: 'main' }, 'main')
  expect(stack.merged).toBe(1)
})
