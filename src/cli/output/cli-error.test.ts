import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatCliError, reportCliError } from './cli-error'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

function hostRefusal(code: string, message = code): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({
    id: '1',
    ok: false,
    error: { code, message },
    _meta: { runtimeId: 'runtime-1' }
  })
}

describe('ended terminal refusals', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['an exited terminal', hostRefusal('terminal_exited'), 'The terminal has exited.'],
    [
      'a terminal refusing input',
      hostRefusal('terminal_not_writable'),
      'The terminal is not accepting input; its process may have exited.'
    ],
    [
      'a local client error',
      new RuntimeClientError('terminal_exited', 'terminal_exited'),
      'The terminal has exited.'
    ],
    [
      'recovery text after the code',
      hostRefusal('terminal_exited', 'terminal_exited (retry id r-1)'),
      'The terminal has exited. (retry id r-1)'
    ],
    [
      'a message the host already worded',
      hostRefusal('terminal_exited', 'Terminal closed by the user.'),
      'Terminal closed by the user.'
    ]
  ])('explains %s', (_label, error, expected) => {
    expect(formatCliError(error)).toBe(expected)
  })

  it('keeps the bare code in --json output', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    reportCliError(hostRefusal('terminal_exited'), true)
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      error: { code: 'terminal_exited', message: 'terminal_exited' }
    })
  })
})

const repoNotFound = () =>
  new RuntimeRpcFailureError({
    id: 'req',
    ok: false,
    error: { code: 'repo_not_found', message: 'repo_not_found' },
    _meta: { runtimeId: 'rt' }
  })

describe('unknown --repo refusal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('names the --repo selector and points at repo list', () => {
    expect(formatCliError(repoNotFound(), { repoSelector: 'nope' })).toBe(
      'No project matches --repo "nope".\nNext step: Run `orca repo list` to see each project id and name.'
    )
  })

  it('lists projects on the same paired server the command targeted', () => {
    expect(
      formatCliError(repoNotFound(), {
        repoSelector: 'nope',
        remoteServerSelected: true,
        remoteServer: { label: '--environment m4air', flag: '--environment m4air' }
      })
    ).toBe(
      'No project matches --repo "nope".\nNext step: Run `orca repo list --environment m4air` to see each project id and name on that server.'
    )
  })

  it('names an inherited paired server that has no flag to repeat', () => {
    expect(
      formatCliError(repoNotFound(), {
        repoSelector: 'nope',
        remoteServerSelected: true,
        remoteServer: { label: 'ORCA_ENVIRONMENT=m4air' }
      })
    ).toBe(
      'No project matches --repo "nope".\nNext step: Run `orca repo list` to see each project id and name on the paired server selected by ORCA_ENVIRONMENT=m4air.'
    )
  })

  it('keeps the wire code when no --repo was passed', () => {
    expect(formatCliError(repoNotFound())).toBe('repo_not_found')
  })

  it('keeps a host message that already explains the refusal', () => {
    const error = new RuntimeClientError('repo_not_found', 'Project abc was removed.')
    expect(formatCliError(error, { repoSelector: 'abc' })).toBe('Project abc was removed.')
  })

  it('leaves --json output as the host sent it', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    reportCliError(repoNotFound(), true, { repoSelector: 'nope' })
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
      id: 'req',
      ok: false,
      error: { code: 'repo_not_found', message: 'repo_not_found' },
      _meta: { runtimeId: 'rt' }
    })
  })
})

describe('unknown --worktree refusal', () => {
  const selectorNotFound = () =>
    new RuntimeClientError('selector_not_found', 'No workspace matches "nope".')

  it('lists workspaces on the same paired server the command targeted', () => {
    expect(
      formatCliError(selectorNotFound(), {
        worktreeSelector: 'nope',
        remoteServerSelected: true,
        remoteServer: { label: '--environment m4air', flag: '--environment m4air' }
      })
    ).toContain(
      'List the exact values, folder workspaces included, with `orca worktree ps --environment m4air --json`; a bare repository id is not a worktree id.'
    )
  })

  it('names an inherited paired server that has no flag to repeat', () => {
    expect(
      formatCliError(selectorNotFound(), {
        worktreeSelector: 'nope',
        remoteServerSelected: true,
        remoteServer: { label: 'ORCA_ENVIRONMENT=m4air' }
      })
    ).toContain(
      'List the exact values, folder workspaces included, with `orca worktree ps --json` on the paired server selected by ORCA_ENVIRONMENT=m4air; a bare repository id is not a worktree id.'
    )
  })

  it('keeps the local listing hint without an explicit server selection', () => {
    expect(formatCliError(selectorNotFound(), { worktreeSelector: 'nope' })).toContain(
      'with `orca worktree ps --json` (add `--environment <id>` for a workspace in another environment)'
    )
  })
})
