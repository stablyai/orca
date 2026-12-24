import { beforeEach, expect, it, vi } from 'vitest'
import { addMRInlineComment, updateMRReviewers } from './merge-request-review-mutations'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn(async () => ({ stdout: '{"id":"d1","notes":[{"id":1}]}', stderr: '' }))
}))

beforeEach(() => {
  vi.mocked(glabExecFileAsync).mockClear()
})

it('sends the position in the query and only body as a glab field', async () => {
  const projectRef = { host: 'gitlab.example', path: 'team/app' }
  const input = { body: 'note', path: 'a b&c.ts', baseSha: 'b', startSha: 's', headSha: 'h' }
  await addMRInlineComment(
    '/repo',
    7,
    { ...input, line: 2, oldLine: 4 },
    undefined,
    null,
    projectRef
  )
  await addMRInlineComment('/repo', 7, { ...input, line: 3 }, undefined, null, projectRef)

  const calls = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args)
  const [context, added] = calls.map((args) => {
    const query = args.find((arg) => arg.includes('/discussions?'))?.split('?')[1]
    return new URLSearchParams(query)
  })
  expect(added?.get('position[new_path]')).toBe('a b&c.ts')
  expect(context?.get('position[new_line]')).toBe('2')
  expect(context?.get('position[old_line]')).toBe('4')
  expect(added?.get('position[new_line]')).toBe('3')
  expect(added?.has('position[old_line]')).toBe(false)
  for (const args of calls) {
    expect(args.filter((_, index) => args[index - 1] === '-f')).toEqual(['body=note'])
  }
})

it('sends reviewer ids as one comma-separated field, empty to clear', async () => {
  const projectRef = { host: 'gitlab.example', path: 'team/app' }
  await updateMRReviewers('/repo', 7, [7, 42], undefined, null, projectRef)
  await updateMRReviewers('/repo', 7, [], undefined, null, projectRef)

  const [setArgs, clearArgs] = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args)
  expect(setArgs?.slice(-2)).toEqual(['-f', 'reviewer_ids=7,42'])
  expect(clearArgs?.slice(-2)).toEqual(['-f', 'reviewer_ids='])
})

it('classifies inline comment errors from stderr rather than command argv', async () => {
  const projectRef = { host: 'gitlab.example', path: 'team/app' }
  const input = {
    body: 'Fix forbidden HTTP 403 bug',
    path: 'a.ts',
    baseSha: 'b',
    startSha: 's',
    headSha: 'h',
    line: 2
  }
  const err = Object.assign(
    new Error(
      'Command failed: glab api -X POST projects/team%2Fapp/merge_requests/7/discussions -f body=Fix forbidden HTTP 403 bug\nglab: HTTP 500 Internal Server Error'
    ),
    { stderr: 'glab: HTTP 500 Internal Server Error', stdout: '' }
  )
  vi.mocked(glabExecFileAsync).mockRejectedValueOnce(err)

  const result = await addMRInlineComment('/repo', 7, input, undefined, null, projectRef)

  expect(result.ok).toBe(false)
  if (!result.ok) {
    expect(result.error).toContain('HTTP 500 Internal Server Error')
    expect(result.error).not.toBe(
      "You don't have permission to edit this issue. Check your GitLab token scopes."
    )
    expect(result.error).not.toContain('Command failed:')
  }
})

it('still classifies real forbidden HTTP 403 stderr as permission denied', async () => {
  const projectRef = { host: 'gitlab.example', path: 'team/app' }
  const input = {
    body: 'looks good',
    path: 'a.ts',
    baseSha: 'b',
    startSha: 's',
    headSha: 'h',
    line: 2
  }
  const err = Object.assign(
    new Error(
      'Command failed: glab api -X POST projects/team%2Fapp/merge_requests/7/discussions -f body=looks good\nglab: HTTP 403 Forbidden'
    ),
    { stderr: 'glab: HTTP 403 Forbidden', stdout: '' }
  )
  vi.mocked(glabExecFileAsync).mockRejectedValueOnce(err)

  const result = await addMRInlineComment('/repo', 7, input, undefined, null, projectRef)

  expect(result).toMatchObject({
    ok: false,
    error: "You don't have permission to edit this issue. Check your GitLab token scopes."
  })
})

it('falls back to error message when stderr is whitespace-only', async () => {
  const projectRef = { host: 'gitlab.example', path: 'team/app' }
  const input = {
    body: 'looks good',
    path: 'a.ts',
    baseSha: 'b',
    startSha: 's',
    headSha: 'h',
    line: 2
  }
  const err = Object.assign(new Error('glab: HTTP 502 Bad Gateway'), {
    stderr: '   \n  ',
    stdout: ''
  })
  vi.mocked(glabExecFileAsync).mockRejectedValueOnce(err)

  const result = await addMRInlineComment('/repo', 7, input, undefined, null, projectRef)

  expect(result.ok).toBe(false)
  if (!result.ok) {
    expect(result.error).toContain('glab: HTTP 502 Bad Gateway')
  }
})
