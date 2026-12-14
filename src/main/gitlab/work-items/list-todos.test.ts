import { expect, it, vi } from 'vitest'
import { listTodos } from './work-item-queries'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

it.each([
  ['a rejected token', () => Promise.reject(new Error('glab: HTTP 401')), /HTTP 401/],
  [
    'an error body with exit 0',
    () => Promise.resolve({ stdout: '{"message":"500 Internal Server Error"}', stderr: '' }),
    /500 Internal Server Error/
  ]
])('rejects on %s instead of reporting an empty to-do list', async (_case, answer, message) => {
  vi.mocked(glabExecFileAsync).mockImplementation(answer)
  await expect(listTodos('/repo')).rejects.toThrow(message)
})
