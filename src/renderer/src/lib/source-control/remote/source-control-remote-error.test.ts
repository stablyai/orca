import { describe, expect, it, vi } from 'vitest'
import {
  GIT_DIVERGENT_PULL_POLICY_MESSAGE,
  normalizeGitErrorMessage
} from '../../../../../shared/git/remotes/git-remote-error'
import { resolveRemoteActionError } from '../../../components/right-sidebar/source-control/sync/remote-refresh'
import {
  type RemoteOperationErrorOptions,
  resolveRemoteOperationErrorMessage
} from './source-control-remote-error'

const i18n = vi.hoisted(() => ({ keyed: true }))

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string, fallback: string, values?: Record<string, string>) =>
    i18n.keyed
      ? [`[${key}]`, ...Object.values(values ?? {})].join(' ')
      : fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values?.[name] ?? '')
}))

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'git:pull': Error: ${message}`)

const networkError = normalizeGitErrorMessage(
  new Error(
    'fatal: unable to access https://example.com/o/r.git/: Could not resolve host: example.com'
  ),
  'fetch'
)
const noUpstreamError = normalizeGitErrorMessage(
  new Error('There is no tracking information for the current branch.'),
  'pull'
)
const divergentError = normalizeGitErrorMessage(
  new Error(
    'hint: You have divergent branches and need to specify how to reconcile them.\nfatal: Need to specify how to reconcile divergent branches.'
  ),
  'pull'
)

const operations: [string, RemoteOperationErrorOptions][] = [
  ['fetch', { isFetch: true }],
  ['fastForward', { isFastForward: true }],
  ['rebase', { isRebase: true }],
  ['pull', { isPull: true }]
]
const sentences: [string, string][] = [
  [networkError, '[sourceControl.remoteError.networkError]'],
  [noUpstreamError, '[sourceControl.remoteError.noUpstream]'],
  [
    divergentError,
    '[sourceControl.remoteError.divergentPullPolicy] git config pull.rebase false git config pull.rebase true git config pull.ff only'
  ]
]

describe('resolveRemoteOperationErrorMessage', () => {
  it.each(
    operations.flatMap(([operation, options]) =>
      sentences.map(([message, detail]) => [operation, options, message, detail] as const)
    )
  )("renders main's sentence through its key on %s (%#)", (operation, options, message, detail) => {
    i18n.keyed = true
    const expected = `[sourceControl.remoteError.failedWithDetail.${operation}] ${detail}`

    expect(resolveRemoteOperationErrorMessage(new Error(message), options)).toBe(expected)
    expect(resolveRemoteOperationErrorMessage(ipcWrapped(message), options)).toBe(expected)
  })

  it('keeps the git config commands whole in the English divergent-pull toast', () => {
    i18n.keyed = false

    expect(divergentError).toBe(GIT_DIVERGENT_PULL_POLICY_MESSAGE)
    expect(resolveRemoteOperationErrorMessage(new Error(divergentError), { isPull: true })).toBe(
      `Pull failed. ${GIT_DIVERGENT_PULL_POLICY_MESSAGE}`
    )
  })

  it("keeps Git's diagnostic line in the pull toast", () => {
    i18n.keyed = false

    expect(
      resolveRemoteOperationErrorMessage(ipcWrapped("fatal: couldn't find remote ref main"), {
        isPull: true
      })
    ).toBe("Pull failed. couldn't find remote ref main")
  })

  it('passes an unrecognised message through unchanged when no operation is named', () => {
    i18n.keyed = true

    expect(resolveRemoteOperationErrorMessage(new Error('Something unexpected happened'))).toBe(
      'Something unexpected happened'
    )
  })

  it('names the pull operation for a Source Control pull banner', () => {
    i18n.keyed = true

    expect(resolveRemoteActionError('pull', new Error(networkError))).toBe(
      '[sourceControl.remoteError.failedWithDetail.pull] [sourceControl.remoteError.networkError]'
    )
  })
})
