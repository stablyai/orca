import { createElement, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailComment, DetailPayload } from '../mobile-tasks-provider-detail-types'
import {
  useMobileTasksGithubReplyMergeActions,
  type useMobileTasksGithubReplyMergeActionsInput
} from './use-mobile-tasks-github-reply-merge-actions'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, Text: 'Text', View: 'View' }))

afterEach(() => vi.restoreAllMocks())

it('keeps an unconfirmed review reply draft until its own thread shows the reply', async () => {
  const item = mountFixture<Extract<TaskItem, { provider: 'github' }>>({
    provider: 'github',
    source: {
      repoId: 'repo-1',
      number: 12,
      type: 'pr',
      url: 'https://github.com/example/project/pull/12',
      prRepo: { owner: 'example', repo: 'project', host: 'github.com' }
    }
  })
  const threadA: DetailComment = {
    id: 1,
    body: 'First review thread',
    path: 'src/index.ts',
    line: 12,
    threadId: 'thread-a'
  }
  const threadB: DetailComment = {
    ...threadA,
    id: 2,
    body: 'Second review thread',
    threadId: 'thread-b'
  }
  const sentAt = '2026-12-29T06:00:00Z'
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(sentAt))
  const client = createFakeRpcClient()
  let comments: DetailComment[] = [threadA, threadB]
  let drafts!: Record<string, string>
  let actions!: ReturnType<typeof useMobileTasksGithubReplyMergeActions>

  function ReplyEditor() {
    const [itemReplyDrafts, setItemReplyDrafts] = useState<Record<string, string>>({
      '1': 'I will update it.'
    })
    drafts = itemReplyDrafts
    actions = useMobileTasksGithubReplyMergeActions(
      mountFixture<useMobileTasksGithubReplyMergeActionsInput>({
        actionItem: item,
        detailPayload: mountFixture<DetailPayload>({ provider: 'github', comments }),
        client,
        itemReplyDrafts,
        setItemReplyDrafts,
        tryBeginMutation: () => () => {},
        claimPublication: () => () => false,
        requestDetailRefresh: () => {},
        setError: () => {}
      })
    )
    return null
  }

  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(createElement(ReplyEditor))
  })
  try {
    await act(async () => {
      const sending = actions.replyToGitHubComment(item, threadA)
      client.requests[0].reject(markRpcDeliveryUnknown(new Error('Connection closed')))
      await sending
    })

    const matchingBody: DetailComment = {
      ...threadB,
      id: 3,
      body: 'I will update it.',
      viewerDidAuthor: true,
      createdAt: sentAt
    }
    comments = [...comments, matchingBody, { ...matchingBody, id: 4, threadId: undefined }]
    await act(async () => renderer.update(createElement(ReplyEditor)))
    expect(drafts).toEqual({ '1': 'I will update it.' })

    comments = [...comments, { ...matchingBody, id: 5, threadId: 'thread-a' }]
    await act(async () => renderer.update(createElement(ReplyEditor)))
    expect(drafts).toEqual({})
  } finally {
    await act(async () => renderer.unmount())
  }
})
