import { describe, expect, it } from 'vitest'
import { GIT_PULL_FAST_FORWARD_ONLY_MESSAGE } from '../../../../../shared/git/remotes/git-remote-error'
import { resolveRemoteOperationErrorMessage } from './source-control-remote-error'

describe('resolveRemoteOperationErrorMessage', () => {
  it.each([
    [{}, 'error: cannot pull with rebase: You have unstaged changes.'],
    [{}, 'error: cannot pull with rebase: Your index contains uncommitted changes.'],
    [{ isRebase: true }, 'error: cannot rebase: You have unstaged changes.']
  ])("treats Git's dirty-tree rebase refusal as local changes blocking (%o)", (options, line) => {
    const wrapped = new Error(`Error invoking remote method 'git:pull': Error: ${line}`)
    const overwriteRefusal = new Error(
      'error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\nPlease commit your changes or stash them before you merge.'
    )

    expect(resolveRemoteOperationErrorMessage(wrapped, options)).toBe(
      resolveRemoteOperationErrorMessage(overwriteRefusal, options)
    )
  })

  it.each([
    [
      'error: cannot run ssh: No such file or directory',
      'cannot run ssh: No such file or directory'
    ],
    [
      'error: failed to push some refs\nremote: Permission to o/r.git denied to u.',
      'Permission to o/r.git denied to u'
    ],
    [
      "Error invoking remote method 'git:push': Error: error: The destination you provided is not a full refname",
      'The destination you provided is not a full refname'
    ],
    [
      "Error invoking remote method 'git:push': Error: fatal: Could not read from remote repository.",
      'Could not read from remote repository'
    ],
    [
      "Error invoking remote method 'git:push': Error: Host key verification failed.",
      'Host key verification failed'
    ],
    [
      'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
      'git@github.com: Permission denied (publickey)'
    ]
  ])("shows Git's cause in the push toast (%s)", (message, detail) => {
    const toast = resolveRemoteOperationErrorMessage(new Error(message), { isPush: true })

    expect(toast).toContain(`. ${detail}. `)
    expect(toast).not.toContain('Error invoking')
  })

  it('shows the ssh cause in the fetch toast without the IPC wrapper', () => {
    const toast = resolveRemoteOperationErrorMessage(
      new Error(
        "Error invoking remote method 'git:fetch': Error: git@github.com: Permission denied (publickey)."
      ),
      { isFetch: true }
    )

    expect(toast).toContain('git@github.com: Permission denied (publickey)')
    expect(toast).not.toContain('Error invoking')
  })

  it('shows a failed pull reason without the IPC wrapper', () => {
    const toast = resolveRemoteOperationErrorMessage(
      new Error(
        "Error invoking remote method 'git:pull': Error: fatal: couldn't find remote ref main"
      )
    )

    expect(toast).toBe("fatal: couldn't find remote ref main")
  })

  it("keeps the generic push toast when Git's only line is its push summary", () => {
    const summaryOnly = new Error(
      "Error invoking remote method 'git:push': Error: error: failed to push some refs to 'https://example.com/o/r.git'"
    )

    expect(resolveRemoteOperationErrorMessage(summaryOnly, { isPush: true })).toBe(
      resolveRemoteOperationErrorMessage(new Error('Command failed: git push'), { isPush: true })
    )
  })

  it('surfaces fast-forward-only refusal copy for both Pull and Sync without connection-error fallback', () => {
    const wrapped = new Error(
      `Error invoking remote method 'git:pull': Error: ${GIT_PULL_FAST_FORWARD_ONLY_MESSAGE}`
    )

    expect(resolveRemoteOperationErrorMessage(wrapped)).toBe(
      'Pull failed. Your git pull is set to fast-forward only. Run git pull --no-rebase --no-ff in a terminal to merge.'
    )
    expect(resolveRemoteOperationErrorMessage(wrapped, { isSync: true })).toBe(
      'Sync failed. Your git pull is set to fast-forward only. Run git pull --no-rebase --no-ff in a terminal to merge.'
    )
  })
})
