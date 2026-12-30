import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveRemoteOperationErrorMessage } from './source-control-remote-error'

const i18n = vi.hoisted(() => ({ keyed: true }))

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string, fallback: string, values?: Record<string, string>) =>
    i18n.keyed
      ? [`[${key}]`, ...Object.values(values ?? {})].join(' ')
      : fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values?.[name] ?? '')
}))

const NETWORK_ERROR = 'Network error. Check your connection.'
const NO_UPSTREAM = 'Branch has no upstream. Publish the branch first.'
const DIVERGENT_PULL =
  'Pull needs a Git pull policy for divergent branches. Configure one for this repository or host, then try again: git config pull.rebase false (merge), git config pull.rebase true (rebase), or git config pull.ff only (fast-forward only).'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'git:pull': Error: ${message}`)

describe('resolveRemoteOperationErrorMessage', () => {
  beforeEach(() => {
    i18n.keyed = true
  })

  it('translates the network and no-upstream sentences main sends', () => {
    expect(resolveRemoteOperationErrorMessage(ipcWrapped(NETWORK_ERROR))).toBe(
      '[sourceControl.remoteError.networkError]'
    )
    expect(resolveRemoteOperationErrorMessage(ipcWrapped(NO_UPSTREAM))).toBe(
      '[sourceControl.remoteError.noUpstream]'
    )
    expect(resolveRemoteOperationErrorMessage(ipcWrapped(NETWORK_ERROR), { isFetch: true })).toBe(
      '[sourceControl.remoteError.failedWithDetail.fetch] [sourceControl.remoteError.networkError]'
    )
  })

  it.each([NETWORK_ERROR, NO_UPSTREAM, DIVERGENT_PULL, "fatal: couldn't find remote ref main"])(
    'shows a plain pull failure in English without a prefix: %s',
    (message) => {
      i18n.keyed = false

      expect(resolveRemoteOperationErrorMessage(ipcWrapped(message))).toBe(message)
    }
  )

  // Why: the pull policy card matches the English sentence.
  it('keeps the divergent-pull sentence untranslated', () => {
    expect(resolveRemoteOperationErrorMessage(ipcWrapped(DIVERGENT_PULL))).toBe(DIVERGENT_PULL)
  })

  // Why: a deleted remote branch is not a connection problem; Git's sentence says what to fix.
  it("keeps Git's missing-ref reason when Sync fails before pushing", () => {
    i18n.keyed = false
    const missing =
      "Your configuration specifies to merge with the ref 'refs/heads/feature/receipt' from the remote, but no such ref was fetched."

    expect(
      resolveRemoteOperationErrorMessage(ipcWrapped(missing), {
        isSync: true,
        isSyncPushStage: false
      })
    ).toBe(`Sync failed. ${missing}`)
  })
})
