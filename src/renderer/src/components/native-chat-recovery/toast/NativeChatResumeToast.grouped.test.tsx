// @vitest-environment happy-dom

import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'
import { resumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'

const NOW = 1_800_000_000_000
const noop = (): void => {}

const COPY_EDITOR: Bot = {
  id: 'copy-editor',
  name: 'Copy Editor',
  hostId: 'local',
  folder: 'copy-editor',
  folderWorkspaceId: 'fw-copy-editor',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

function chat(
  index: number,
  latestPrompt: string,
  workspaceId = 'demo-workspace'
): ResumeCandidate {
  return {
    sessionId: `chat-${index}`,
    workspaceId,
    agent: 'claude',
    trigger: 'update',
    latestPrompt,
    recordedAt: NOW - (index + 1) * 60_000
  }
}

function failed(candidate: ResumeCandidate): ResumeFailure {
  return {
    ...candidate,
    failedAt: NOW,
    outcome: 'refused',
    reason: 'agent_session_not_attached',
    retryable: true
  }
}

function finishedRun(chats: readonly ResumeCandidate[]): ResumeRun {
  return {
    startedAt: NOW,
    startedBy: 'launch',
    entries: chats.map((candidate) => ({ candidate })),
    inFlight: false,
    continued: chats.map((candidate) => ({ sessionId: candidate.sessionId, outcome: 'continued' }))
  }
}

afterEach(cleanup)

it('ends each row that needs the person with Open, names its bot, and folds the resumed into one line', () => {
  const home = chat(0, 'Home', 'folder:fw-copy-editor')
  const resumed = [chat(1, 'Tighten onboarding copy'), chat(2, 'Write release notes')]
  render(
    <NativeChatResumeToast
      view={resumeToastView(
        finishedRun([home, ...resumed]),
        [],
        new Map([[home.sessionId, failed(home)]])
      )}
      listedAt={NOW}
      defaultExpanded
      nameFor={(_sessionId, fallback) => fallback}
      botFor={(candidate) =>
        candidate.workspaceId === 'folder:fw-copy-editor' ? COPY_EDITOR : null
      }
      onResume={noop}
      onRowAction={noop}
      onDismissAll={noop}
      onOpenSettings={noop}
      onClose={noop}
    />
  )

  const rows = within(screen.getByRole('list', { name: 'Agents' })).getAllByRole('listitem')
  // Only the chat that needs the person keeps a row; the two that resumed are counted, not listed.
  expect(rows).toHaveLength(1)
  expect(within(rows[0]!).getByText('Copy Editor')).toBeTruthy()
  const actions = within(rows[0]!)
    .getAllByRole('button')
    .map((button) => button.textContent)
  expect(actions).toEqual(['Dismiss', 'Retry', 'Open'])
  expect(screen.queryByText('Tighten onboarding copy')).toBeNull()
  expect(screen.getByText('Resumed 2')).toBeTruthy()
})

it('heads a retry still in flight as Resuming, apart from the agents that need the person', () => {
  const retried = chat(0, 'Home', 'folder:fw-copy-editor')
  const stillFailed = chat(1, 'Fix the flaky Windows path test')
  const { container } = render(
    <NativeChatResumeToast
      view={resumeToastView(
        {
          startedAt: NOW,
          startedBy: 'user',
          entries: [{ candidate: retried }],
          inFlight: true,
          resumedBefore: [chat(2, 'Write release notes')]
        },
        [retried, stillFailed],
        new Map([[stillFailed.sessionId, failed(stillFailed)]])
      )}
      listedAt={NOW}
      defaultExpanded
      nameFor={(_sessionId, fallback) => fallback}
      onResume={noop}
      onRowAction={noop}
      onOpenSettings={noop}
      onClose={noop}
    />
  )

  const headings = [...container.querySelectorAll('li[aria-hidden="true"]')].map(
    (heading) => heading.textContent
  )
  expect(headings).toEqual(['Needs you · 1', 'Resuming · 1'])
  expect(screen.getByText('Resumed 1')).toBeTruthy()
})
