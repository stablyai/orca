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

it('sends reviewer ids as one comma-separated field, 0 to clear the last reviewer', async () => {
  const projectRef = { host: 'gitlab.example', path: 'team/app' }
  await updateMRReviewers('/repo', 7, [7, 42], undefined, null, projectRef)
  await updateMRReviewers('/repo', 7, [], undefined, null, projectRef)

  const [setArgs, clearArgs] = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args)
  expect(setArgs?.slice(-2)).toEqual(['-f', 'reviewer_ids=7,42'])
  expect(clearArgs?.slice(-2)).toEqual(['-f', 'reviewer_ids=0'])
})
