import { expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { COMMAND_SPECS } from '../specs/index'
import { RuntimeClient } from '../runtime/client'
import { LINEAR_COMMENT_WRITE_HANDLERS } from './linear-comment-write'

function run(argv: string[]) {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: {}
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = LINEAR_COMMENT_WRITE_HANDLERS['linear comment add']!({
    flags: parsed.flags,
    client,
    json: true,
    cwd: '/repo'
  })
  return { done, call }
}

// An empty --reply-to would be dropped as "flag not given" and land as a top-level comment.
it('rejects an empty --reply-to instead of posting a top-level comment', async () => {
  const { done, call } = run([
    'linear',
    'comment',
    'add',
    'ENG-1',
    '--body',
    'Looks good',
    '--reply-to',
    ''
  ])
  await expect(done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'Missing value for --reply-to'
  })
  expect(call).not.toHaveBeenCalled()
})

it('still threads a comment named by --reply-to', async () => {
  const commentId = '0f3c1a52-8a1e-4c0b-9d2e-6b7a8c9d0e1f'
  const { done, call } = run([
    'linear',
    'comment',
    'add',
    'ENG-1',
    '--body',
    'Looks good',
    '--reply-to',
    commentId
  ])
  await done
  expect(call).toHaveBeenCalledWith(
    'linear.issueAddComment',
    expect.objectContaining({ replyTo: commentId }),
    expect.anything()
  )
})
