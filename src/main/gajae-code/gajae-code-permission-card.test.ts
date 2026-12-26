import { expect, it } from 'vitest'
import { OMP_ACP_DIALECT } from '../acp/acp-dialects/omp-dialect'
import { acpPermissionPresentation } from '../acp/requests/acp-timeline-requests'
import { GAJAE_CODE_ACP_DIALECT } from './gajae-code-acp-dialect'

const detail = (title: string, rawInput: unknown, dialect = GAJAE_CODE_ACP_DIALECT) => {
  const params = {
    sessionId: 's',
    toolCall: { toolCallId: 'c', title, rawInput },
    options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }]
  }
  const { body } = acpPermissionPresentation(params, undefined, undefined, dialect)
  return 'detail' in body ? body.detail : undefined
}

it('shows what would run under a title that only previews it', () => {
  const cells = [
    { language: 'js', title: 'tidy', code: 'rm(a)' },
    { language: 'py', code: 'b()' }
  ]
  expect(detail('tidy', { cells })).toBe('rm(a)\n\nb()')
  const command = `echo ${'x'.repeat(100)} && rm -rf build`
  expect(detail(command.slice(0, 80), { command })).toBe(command)
  expect(detail('ls', { command: 'ls', host: 'build-box' })).toContain('build-box')
  expect(detail('ls', { command: 'ls', timeout: 300 })).toBe('ls')
  expect(detail('ls', { command: 'ls', timeout: 300, cwd: '/srv' })).toContain('/srv')
  expect(detail('ls', { command: 'ls', env: { TOKEN_FILE: '/srv/t' } })).toContain('TOKEN_FILE')
  expect(detail('github', { op: 'pr_create', body: 'release notes' })).toContain('release notes')
})

it('names a command row after its tool, not after the command it already shows', () => {
  const name = (title: string) =>
    GAJAE_CODE_ACP_DIALECT.toolName?.({ toolCallId: 'c', title }) ?? title
  expect(name('bash: echo third > third.txt')).toBe('bash')
  // An intent or another tool's subject is not repeated by the row, so it stays.
  expect(name('Writes the third file')).toBe('Writes the third file')
  expect(name('read: notes.txt')).toBe('read: notes.txt')
})

it("leaves another agent's titled card as it was", () => {
  expect(detail('Run', { command: 'rm -rf build' }, OMP_ACP_DIALECT)).toBeNull()
})
