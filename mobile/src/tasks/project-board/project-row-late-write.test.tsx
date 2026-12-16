import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { resetDurableDraftFieldsForTests } from '../../drafts/durable-draft-fields'
import { useMobileTasksItemState } from '../item-detail/use-mobile-tasks-item-state'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type {
  DetailComment,
  DetailPayload,
  GitHubDetailFile
} from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectField, GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { useMobileTasksProjectDetailLoading } from './use-mobile-tasks-project-detail-loading'
import { useMobileTasksProjectFileMergeActions } from './use-mobile-tasks-project-file-merge-actions'
import { useMobileTasksProjectMetadataActions } from './use-mobile-tasks-project-metadata-actions'
import { useMobileTasksProjectReviewCheckActions } from './use-mobile-tasks-project-review-check-actions'
import { useMobileTasksProjectThreadReplyActions } from './use-mobile-tasks-project-thread-reply-actions'
import { useMobileTasksProjectWorkspaceCommentActions } from './use-mobile-tasks-project-workspace-comment-actions'
import { useMobileTasksWorkspaceAndProjectState } from './use-mobile-tasks-workspace-and-project-state'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))

function projectRow(
  id: string,
  number: number | null,
  itemType: GitHubProjectRow['itemType'] = 'ISSUE'
): GitHubProjectRow {
  return {
    id,
    itemType,
    content: {
      number,
      title: id,
      body: '',
      url: null,
      state: 'OPEN',
      isDraft: itemType === 'PULL_REQUEST' ? false : null,
      repository: 'acme/app',
      labels: [],
      assignees: []
    },
    updatedAt: ''
  }
}

const issueA = projectRow('A', 1)
const issueB = projectRow('B', 2)
const prA = projectRow('A', 1, 'PULL_REQUEST')
const prB = projectRow('B', 2, 'PULL_REQUEST')

function projectDetail(name: string, files: GitHubDetailFile[] = []): DetailPayload {
  return {
    provider: 'github',
    body: `${name} body`,
    comments: [],
    labels: [`${name}-label`],
    assignees: [`${name}-assignee`],
    reviewRequests: [{ login: `${name}-reviewer`, name: null, avatarUrl: null }],
    latestReviews: [],
    headSha: `sha-${name}`,
    pullRequestId: `pr-${name}`,
    checks: [{ name: `${name}-ci`, status: 'completed', conclusion: 'failure', url: null }],
    files
  }
}

const detailA = projectDetail('a')
const detailB = projectDetail('b')
const estimate: GitHubProjectField = {
  kind: 'field',
  id: 'field-estimate',
  name: 'Estimate',
  dataType: 'NUMBER'
}

type RouteModel = Parameters<typeof useMobileTasksWorkspaceAndProjectState>[0]
type WorkspaceModel = Parameters<typeof useMobileTasksProjectWorkspaceCommentActions>[0]

function useProjectRowActions(workspace: WorkspaceModel) {
  const comments = useMobileTasksProjectWorkspaceCommentActions(workspace)
  const metadata = useMobileTasksProjectMetadataActions(
    useMobileTasksProjectThreadReplyActions(comments)
  )
  return useMobileTasksProjectFileMergeActions(useMobileTasksProjectReviewCheckActions(metadata))
}

type ProjectRowActions = ReturnType<typeof useProjectRowActions>
let root: ReactTestRenderer | null = null
afterEach(() => {
  act(() => root?.unmount())
  resetDurableDraftFieldsForTests()
})

// Opens `rowA` on the real project row state and action stages; tests then leave it and answer.
// `loadDetail` adds the project detail loader stage; without a client read it only clears the detail.
function openRowA(
  rowA: GitHubProjectRow,
  loadDetail: (workspace: WorkspaceModel) => WorkspaceModel = (workspace) => workspace
) {
  const client = createFakeRpcClient()
  let model!: ProjectRowActions
  function Screen() {
    const [error, setError] = useState('')
    const item = useMobileTasksItemState()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the only earlier-stage fields the state hook and the actions read.
    const route = { ...item, actionItem: null, client, error, setError } as unknown as RouteModel
    const state = useMobileTasksWorkspaceAndProjectState(route)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real state plus the project table and repo lookups the actions read.
    const workspace = {
      ...state,
      activeGitHubProjectHost: 'github.com',
      githubProjectTable: { project: { id: 'project-1' }, selectedView: { fields: [] }, rows: [] },
      setGithubProjectTable: () => {},
      findProjectRowRepo: () => ({ id: 'repo-1' })
    } as unknown as WorkspaceModel
    model = useProjectRowActions(loadDetail(workspace))
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  act(() => model.setProjectRowItem(rowA))
  act(() => model.setProjectRowDetail(detailA))
  const answer = (method: string, response: RpcResponse) =>
    act(async () => {
      expect(client.requests[0].method).toBe(method)
      client.requests[0].resolve(response)
    })
  const envelope = { id: '1', _meta: { runtimeId: 'r' } }
  return {
    model: () => model,
    start: (action: (current: ProjectRowActions) => Promise<void>) => act(() => void action(model)),
    openRowB: (rowB: GitHubProjectRow, detail: DetailPayload = detailB) => {
      act(() => model.setProjectRowItem(rowB))
      act(() => model.setProjectRowDetail(detail))
    },
    reply: (method: string, result: unknown) => answer(method, { ...envelope, ok: true, result }),
    fail: (method: string, message: string) =>
      answer(method, { ...envelope, ok: false, error: { code: 'runtime_error', message } })
  }
}

// A late failure must land on the list under the left item's number, never in the open drawer.
function expectReportedOnList(run: ReturnType<typeof openRowA>, message: string) {
  expect(run.model().projectRowDetailError).toBe('')
  expect(run.model().error).toBe(`#1: ${message}`)
  expect(run.model().projectMutating).toBe(false)
}

// Sends a comment on A, then opens B before A's reply arrives.
function sendCommentOnAThenOpenB() {
  const run = openRowA(issueA)
  act(() => run.model().setProjectCommentDraft('for A'))
  run.start((model) => model.addProjectRowComment(issueA))
  run.openRowB(issueB)
  act(() => run.model().setProjectCommentDraft('for B'))
  return run
}

it('keeps a comment posted on a left row out of the open row and its draft', async () => {
  const run = sendCommentOnAThenOpenB()
  await run.reply('github.project.addIssueCommentBySlug', {
    ok: true,
    comment: { id: 9, body: 'for A' }
  })

  expect(run.model().projectMutating).toBe(false)
  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().projectCommentDraft).toBe('for B')
  act(() => run.model().setProjectRowItem(issueA))
  expect(run.model().projectCommentDraft).toBe('')
})

it('reports a failed comment on a left row on the list and keeps its draft', async () => {
  const run = sendCommentOnAThenOpenB()
  await run.reply('github.project.addIssueCommentBySlug', {
    ok: false,
    error: { type: 'network', message: 'Network down' }
  })

  expectReportedOnList(run, 'Network down')
  act(() => run.model().setProjectRowItem(issueA))
  expect(run.model().projectCommentDraft).toBe('for A')
  expect(run.model().error).toBe('')
})

const labelAndAssignee = { addLabels: ['urgent'], addAssignees: ['alice'] }

it("keeps a label and assignee added on item A out of item B's open drawer", async () => {
  const run = openRowA(issueA)
  run.start((model) => model.mutateProjectRowMetadata(issueA, labelAndAssignee))
  run.openRowB(issueB)
  await run.reply('github.project.updateIssueBySlug', { ok: true })

  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().projectMutating).toBe(false)
})

it("reports item A's failed label change on the list, not in item B's drawer", async () => {
  const run = openRowA(issueA)
  run.start((model) => model.mutateProjectRowMetadata(issueA, labelAndAssignee))
  run.openRowB(issueB)
  await run.fail('github.project.updateIssueBySlug', 'Network down')

  expectReportedOnList(run, 'Network down')
})

it('updates the labels and assignees of the item that is still open', async () => {
  const run = openRowA(issueA)
  run.start((model) => model.mutateProjectRowMetadata(issueA, labelAndAssignee))
  await run.reply('github.project.updateIssueBySlug', { ok: true })

  const shown = run.model().projectRowDetail
  expect(shown?.provider === 'github' ? [shown.labels, shown.assignees] : null).toEqual([
    ['a-label', 'urgent'],
    ['a-assignee', 'alice']
  ])
})

it("keeps item B's field draft when item A's clear of that field lands", async () => {
  const run = openRowA(issueA)
  run.start((model) => model.mutateProjectRowField(issueA, estimate, null))
  run.openRowB(issueB)
  act(() => run.model().setProjectFieldDrafts({ [estimate.id]: '5' }))
  await run.reply('github.project.clearItemField', { ok: true })

  expect(run.model().projectFieldDrafts).toEqual({ [estimate.id]: '5' })
})

it('clears the field draft of the item that is still open', async () => {
  const run = openRowA(issueA)
  act(() => run.model().setProjectFieldDrafts({ [estimate.id]: '3' }))
  run.start((model) => model.mutateProjectRowField(issueA, estimate, null))
  await run.reply('github.project.clearItemField', { ok: true })

  expect(run.model().projectFieldDrafts).toEqual({ [estimate.id]: '' })
})

it("reports item A's failed field change on the list, not in item B's drawer", async () => {
  const run = openRowA(issueA)
  run.start((model) => model.mutateProjectRowField(issueA, estimate, null))
  run.openRowB(issueB)
  await run.fail('github.project.clearItemField', 'Field gone')

  expectReportedOnList(run, 'Field gone')
})

it('names a left draft issue by its title when its failed field change lands on the list', async () => {
  const draftA = projectRow('Draft A', null, 'DRAFT_ISSUE')
  const run = openRowA(draftA)
  run.start((model) => model.mutateProjectRowField(draftA, estimate, null))
  run.openRowB(issueB)
  await run.fail('github.project.clearItemField', 'Field gone')

  expect(run.model().projectRowDetailError).toBe('')
  expect(run.model().error).toBe('Draft A: Field gone')
})

it("reports item A's failed issue type change on the list, not in item B's drawer", async () => {
  const run = openRowA(issueA)
  run.start((model) => model.mutateProjectRowIssueType(issueA, null))
  run.openRowB(issueB)
  await run.fail('github.project.updateIssueTypeBySlug', 'Type gone')

  expectReportedOnList(run, 'Type gone')
})

const passedA = [{ name: 'a-ci', status: 'completed', conclusion: 'success', url: null }]

it("keeps PR A's refreshed checks out of PR B's open drawer", async () => {
  const run = openRowA(prA)
  run.start((model) => model.refreshProjectGitHubChecks(prA))
  run.openRowB(prB)
  await run.reply('github.prChecks', passedA)

  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().projectMutating).toBe(false)
})

it("reports PR A's failed checks refresh on the list, not in PR B's drawer", async () => {
  const run = openRowA(prA)
  run.start((model) => model.refreshProjectGitHubChecks(prA))
  run.openRowB(prB)
  await run.fail('github.prChecks', 'gh timed out')

  expectReportedOnList(run, 'gh timed out')
})

it('updates the checks of the PR that is still open', async () => {
  const run = openRowA(prA)
  run.start((model) => model.refreshProjectGitHubChecks(prA))
  await run.reply('github.prChecks', passedA)

  const shown = run.model().projectRowDetail
  expect(shown?.provider === 'github' ? shown.checks : null).toEqual(passedA)
})

it("reports PR A's failed checks rerun on the list, not in PR B's drawer", async () => {
  const run = openRowA(prA)
  run.start((model) => model.rerunProjectGitHubChecks(prA, true))
  run.openRowB(prB)
  await run.fail('github.rerunPRChecks', 'Rerun refused')

  expectReportedOnList(run, 'Rerun refused')
})

it("keeps PR A's requested reviewers and the typed draft out of PR B's drawer", async () => {
  const run = openRowA(prA)
  act(() => run.model().setProjectReviewersDraft('alice'))
  run.start((model) => model.requestProjectGitHubReviewers(prA))
  run.openRowB(prB)
  act(() => run.model().setProjectReviewersDraft('bob'))
  await run.reply('github.requestPRReviewers', { ok: true })

  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().projectReviewersDraft).toBe('bob')
})

it("reports PR A's failed reviewer request on the list, not in PR B's drawer", async () => {
  const run = openRowA(prA)
  run.start((model) => model.requestProjectGitHubReviewers(prA, ['carol']))
  run.openRowB(prB)
  await run.fail('github.requestPRReviewers', 'Reviewer unknown')

  expectReportedOnList(run, 'Reviewer unknown')
})

it('adds requested reviewers to the PR that is still open', async () => {
  const run = openRowA(prA)
  run.start((model) => model.requestProjectGitHubReviewers(prA, ['carol']))
  await run.reply('github.requestPRReviewers', { ok: true })

  const shown = run.model().projectRowDetail
  expect(shown?.provider === 'github' ? shown.reviewRequests.map((r) => r.login) : null).toEqual([
    'a-reviewer',
    'carol'
  ])
})

const sharedFile: GitHubDetailFile = { path: 'src/app.ts', viewerViewedState: 'UNVIEWED' }

it("keeps PR A's viewed file out of PR B's file with the same path", async () => {
  const run = openRowA(prA)
  act(() => run.model().setProjectRowDetail(projectDetail('a', [sharedFile])))
  run.start((model) => model.toggleProjectGitHubFileViewed(prA, sharedFile))
  const detailBWithFile = projectDetail('b', [sharedFile])
  run.openRowB(prB, detailBWithFile)
  await run.reply('github.setPRFileViewed', true)

  expect(run.model().projectRowDetail).toEqual(detailBWithFile)
  expect(run.model().projectMutating).toBe(false)
})

it("reports PR A's failed viewed toggle on the list, not in PR B's drawer", async () => {
  const run = openRowA(prA)
  act(() => run.model().setProjectRowDetail(projectDetail('a', [sharedFile])))
  run.start((model) => model.toggleProjectGitHubFileViewed(prA, sharedFile))
  run.openRowB(prB)
  await run.fail('github.setPRFileViewed', 'Viewed state refused')

  expectReportedOnList(run, 'Viewed state refused')
})

it('marks the file viewed on the PR that is still open', async () => {
  const run = openRowA(prA)
  act(() => run.model().setProjectRowDetail(projectDetail('a', [sharedFile])))
  run.start((model) => model.toggleProjectGitHubFileViewed(prA, sharedFile))
  await run.reply('github.setPRFileViewed', true)

  const shown = run.model().projectRowDetail
  expect(shown?.provider === 'github' ? shown.files : null).toEqual([
    { ...sharedFile, viewerViewedState: 'VIEWED' }
  ])
})

it("keeps PR B's detail and expanded file when PR A's checks rerun lands", async () => {
  const run = openRowA(prA, useMobileTasksProjectDetailLoading)
  run.start((model) => model.rerunProjectGitHubChecks(prA, true))
  run.openRowB(prB)
  act(() => run.model().setExpandedPrFilePath(sharedFile.path))
  await run.reply('github.rerunPRChecks', { ok: true })

  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().expandedPrFilePath).toBe(sharedFile.path)
  expect(run.model().projectMutating).toBe(false)
})

const threadComment: DetailComment = {
  id: 7,
  author: 'octocat',
  body: 'a thought',
  createdAt: '',
  threadId: 'thread-1'
}

function replyOnPrAThenOpenB() {
  const run = openRowA(prA)
  act(() => run.model().setItemReplyDrafts({ [threadComment.id]: 'for A' }))
  run.start((model) => model.replyToProjectGitHubComment(prA, threadComment))
  run.openRowB(prB)
  return run
}

it("keeps PR A's thread reply out of PR B's open drawer", async () => {
  const run = replyOnPrAThenOpenB()
  await run.reply('github.addIssueComment', { ok: true, comment: { id: 8, body: 'for A' } })

  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().projectMutating).toBe(false)
})

it("reports PR A's failed thread reply on the list, not in PR B's drawer", async () => {
  const run = replyOnPrAThenOpenB()
  await run.fail('github.addIssueComment', 'Reply refused')

  expectReportedOnList(run, 'Reply refused')
})

it("reports PR A's failed comment delete on the list, not in PR B's drawer", async () => {
  const run = openRowA(prA)
  run.start((model) => model.deleteProjectRowComment(prA, threadComment))
  run.openRowB(prB)
  await run.fail('github.project.deleteIssueCommentBySlug', 'Delete refused')

  expectReportedOnList(run, 'Delete refused')
})

it("reports PR A's failed thread resolve on the list, not in PR B's drawer", async () => {
  const run = openRowA(prA)
  run.start((model) => model.toggleProjectGitHubReviewThread(prA, threadComment))
  run.openRowB(prB)
  await run.fail('github.resolveReviewThread', 'Resolve refused')

  expectReportedOnList(run, 'Resolve refused')
})

it("reports item A's failed comment edit on the list, not in item B's drawer", async () => {
  const run = openRowA(issueA)
  act(() => run.model().setProjectEditingCommentDraft('edited'))
  run.start((model) => model.updateProjectRowComment(issueA, threadComment))
  run.openRowB(issueB)
  await run.fail('github.project.updateIssueCommentBySlug', 'Edit refused')

  expectReportedOnList(run, 'Edit refused')
})

it("keeps item B's comment edit open when item A's comment edit lands", async () => {
  const run = openRowA(issueA)
  act(() => run.model().setProjectEditingCommentDraft('edited on A'))
  run.start((model) => model.updateProjectRowComment(issueA, threadComment))
  run.openRowB(issueB)
  act(() => {
    run.model().setProjectEditingCommentId('11')
    run.model().setProjectEditingCommentDraft('editing on B')
  })
  await run.reply('github.project.updateIssueCommentBySlug', { ok: true })

  expect(run.model().projectEditingCommentId).toBe('11')
  expect(run.model().projectEditingCommentDraft).toBe('editing on B')
  expect(run.model().projectMutating).toBe(false)
})

const sharedFileLineKey = `${sharedFile.path}:3`

function commentOnFileOfPrAThenOpenB() {
  const run = openRowA(prA)
  act(() => run.model().setPrFileCommentDrafts({ [sharedFileLineKey]: 'for A' }))
  run.start((model) => model.addProjectGitHubFileReviewComment(prA, sharedFile, 3))
  run.openRowB(prB)
  return run
}

it("keeps PR A's file review comment out of PR B's open drawer and its draft", async () => {
  const run = commentOnFileOfPrAThenOpenB()
  act(() => run.model().setPrFileCommentDrafts({ [sharedFileLineKey]: 'for B' }))
  await run.reply('github.addPRReviewComment', { ok: true, comment: { id: 8, body: 'for A' } })

  expect(run.model().projectRowDetail).toEqual(detailB)
  expect(run.model().prFileCommentDrafts).toEqual({ [sharedFileLineKey]: 'for B' })
  expect(run.model().projectMutating).toBe(false)
})

it("reports PR A's failed file review comment on the list, not in PR B's drawer", async () => {
  const run = commentOnFileOfPrAThenOpenB()
  await run.fail('github.addPRReviewComment', 'Comment refused')

  expectReportedOnList(run, 'Comment refused')
})

it('adds a thread reply to the PR that is still open', async () => {
  const run = openRowA(prA)
  act(() => run.model().setItemReplyDrafts({ [threadComment.id]: 'for A' }))
  run.start((model) => model.replyToProjectGitHubComment(prA, threadComment))
  await run.reply('github.addIssueComment', { ok: true, comment: { id: 8, body: 'for A' } })

  const shown = run.model().projectRowDetail
  expect(shown?.provider === 'github' ? shown.comments.map((c) => c.id) : null).toEqual([8])
})
