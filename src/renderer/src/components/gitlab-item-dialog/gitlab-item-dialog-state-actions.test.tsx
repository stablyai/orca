// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { mapMRToWorkItem } from '../../../../main/gitlab/requests/gitlab-response-mapping'
import GitLabItemDialog from './GitLabItemDialog'

const api = vi.hoisted(() => ({
  workItemDetails: vi.fn(async () => null),
  listLabels: vi.fn(async () => []),
  closeMR: vi.fn(async () => ({ ok: true as const }))
}))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({ gitLabApiFor: () => api }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

/** A list row as main builds it from GitLab's merge request JSON. */
function gitLabMergeRequestRow(state: string, draft = false) {
  return mapMRToWorkItem(
    { iid: 7, id: 70, title: 'Tidy config', state, draft, web_url: '', labels: [] },
    'repo'
  )
}

function actions(item: ReturnType<typeof gitLabMergeRequestRow>) {
  render(
    <GitLabItemDialog
      item={item}
      repoPath="/repo"
      repoId="repo"
      onClose={() => {}}
      onItemChanged={() => {}}
    />
  )
  // The header's X is also named "Close"; the state action is the one with visible text.
  const close = screen.queryAllByRole('button', { name: 'Close' }).find((b) => b.textContent)
  return {
    close: close ?? null,
    merge: screen.queryByRole('button', { name: 'Merge' }) !== null,
    reopen: screen.queryByRole('button', { name: 'Reopen' }) !== null
  }
}

it('offers Close, but not Merge, for an open draft merge request', async () => {
  const shown = actions(gitLabMergeRequestRow('opened', true))
  expect(shown).toEqual({ close: expect.any(HTMLElement), merge: false, reopen: false })

  assert(shown.close)
  fireEvent.click(shown.close)
  await vi.waitFor(() =>
    expect(api.closeMR).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo', iid: 7 }))
  )
})

it('keeps Close and Merge for an open merge request, and no Close once closed or merged', () => {
  expect(actions(gitLabMergeRequestRow('opened'))).toEqual({
    close: expect.any(HTMLElement),
    merge: true,
    reopen: false
  })
  cleanup()
  expect(actions(gitLabMergeRequestRow('closed'))).toEqual({
    close: null,
    merge: false,
    reopen: true
  })
  cleanup()
  expect(actions(gitLabMergeRequestRow('merged'))).toEqual({
    close: null,
    merge: false,
    reopen: false
  })
})
