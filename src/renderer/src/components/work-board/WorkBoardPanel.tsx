import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAllAgentPaneThreads } from '@/components/activity/threads/use-agent-pane-threads'
import { isActivityInboxToDo } from '@/components/activity/inbox/activity-inbox'
import { createActivityThreadActions } from '@/components/activity/thread-list/activity-thread-actions'
import type { AgentPaneThread } from '@/components/activity/threads/activity-thread-types'
import { useFileListOperationOwner } from '../right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { parseAskFromStatus } from '../../../../shared/native-chat/input/native-chat-ask'
import { findWorkspaceProject } from '../../../../shared/workspace-setup/orca-yaml-workspace-projects'
import type { PersistantWorkBoardItem } from '../../../../shared/orchestration/persistant-work-board'
import { WorkBoard, type WorkBoardQuestion } from './WorkBoard'
import { refreshWorkBoard, useWorkBoard } from './use-work-board'
import { useActiveAgentSession } from './use-active-agent-session'
import { useWorkspaceProjects } from './use-workspace-projects'
import { usePersistantKnowledge } from './use-persistant-knowledge'
import { workBoardTarget } from './work-board-target'

function threadSessionId(thread: AgentPaneThread): string | null {
  return chatPaneKeySessionId(thread.paneKey) ?? thread.currentAgentEntry?.orcaSessionId ?? null
}

function questionText(thread: AgentPaneThread): string {
  const entry = thread.currentAgentEntry ?? thread.paneEntry
  const ask = entry ? parseAskFromStatus(entry.interactivePrompt, entry.toolName) : null
  return (
    ask?.questions.map((q) => q.question).find(Boolean) ??
    thread.responsePreview.trim().split('\n')[0] ??
    ''
  )
}

const noop = (): void => undefined
const threadActions = createActivityThreadActions({
  getMarkAllReadThreads: () => [],
  acknowledgeAgents: noop,
  unacknowledgeAgents: noop
})

export default function WorkBoardPanel(): React.JSX.Element {
  const t = useTranslate()
  const workspace = useAppStoreKey('activeWorktreeId')
  const worktree = useActiveWorktree()
  const repo = useRepoById(worktree?.repoId ?? null)
  const owner = useFileListOperationOwner(workspace)
  const target = workBoardTarget(owner)
  const board = useWorkBoard(target)
  const knowledge = usePersistantKnowledge(target)
  const projects = useWorkspaceProjects({
    target,
    workspace,
    root: workspaceFileRoot(worktree),
    connectionId: repo?.connectionId ?? undefined
  })
  const session = useActiveAgentSession(workspace)
  const { allThreads } = useAllAgentPaneThreads({ inbox: true })
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const items = board.items
  const workBySession = useMemo(() => {
    const map = new Map<string, PersistantWorkBoardItem>()
    for (const item of items ?? []) {
      for (const id of item.sessionIds) {
        map.set(id, item)
      }
    }
    return map
  }, [items])

  const threadBySession = useMemo(() => {
    const map = new Map<string, AgentPaneThread>()
    for (const thread of allThreads) {
      const id = threadSessionId(thread)
      if (id && (!map.has(id) || thread.latestTimestamp > map.get(id)!.latestTimestamp)) {
        map.set(id, thread)
      }
    }
    return map
  }, [allThreads])

  const questionThreads = useMemo(() => allThreads.filter(isActivityInboxToDo), [allThreads])
  const questions: WorkBoardQuestion[] = useMemo(
    () =>
      questionThreads.map((thread) => {
        const id = threadSessionId(thread)
        const item = id ? workBySession.get(id) : undefined
        return {
          key: thread.paneKey,
          workId: item?.work.id ?? null,
          title: item?.work.title ?? thread.paneTitle,
          question: questionText(thread),
          since: thread.currentAgentEntry?.stateStartedAt ?? thread.latestTimestamp
        }
      }),
    [questionThreads, workBySession]
  )

  const label = (project: string | null): string | null =>
    project ? (findWorkspaceProject(projects, project)?.name ?? project) : null
  const threadOf = (item: PersistantWorkBoardItem): AgentPaneThread | undefined =>
    item.sessionIds.map((id) => threadBySession.get(id)).find(Boolean)

  const currentWork = session ? workBySession.get(session.sessionId) : undefined

  return (
    <WorkBoard
      items={items}
      summary={board.summary}
      knowledge={knowledge}
      questions={questions}
      unavailable={board.unavailable}
      now={now}
      projectLabel={label}
      projects={projects.map((p) => p.name)}
      current={
        session ? { title: session.title, workTitle: currentWork?.work.title ?? null } : null
      }
      canOpen={(item) => threadOf(item) !== undefined}
      onOpenWork={(item) => {
        const thread = threadOf(item)
        if (thread) {
          threadActions.selectThread(thread)
        }
      }}
      onOpenQuestion={(question) => {
        const thread = questionThreads.find((q) => q.paneKey === question.key)
        if (thread) {
          threadActions.selectThread(thread)
        }
      }}
      onResolveDecision={async (id, option) => {
        if (!target) {
          return false
        }
        try {
          await callRuntimeRpc(target, 'orchestration.gateResolve', { id, resolution: option })
          refreshWorkBoard(target)
          return true
        } catch {
          toast.error(
            t('workBoard.resolveFailed', 'Could not send the answer. Answer it in its chat.')
          )
          return false
        }
      }}
      onArchive={async (item) => {
        if (!target) {
          return
        }
        try {
          await callRuntimeRpc(target, 'orchestration.persistant.workUpdate', {
            workId: item.work.id,
            expectedRevision: item.work.revision,
            state: 'archived'
          })
          refreshWorkBoard(target)
        } catch {
          toast.error(t('workBoard.archiveFailed', 'Could not archive. Try again.'))
        }
      }}
      onCreate={async ({ title, project, objective, acceptance, authority }) => {
        if (!target || !session) {
          return false
        }
        try {
          await callRuntimeRpc(target, 'orchestration.persistant.workCreate', {
            title,
            project,
            objective,
            acceptance,
            authority,
            sessionId: session.sessionId
          })
          refreshWorkBoard(target)
          return true
        } catch {
          toast.error(t('workBoard.createFailed', 'Could not track this chat. Try again.'))
          return false
        }
      }}
      onCreateKnowledge={async ({ title, body }) => {
        if (!target) {
          return false
        }
        try {
          await callRuntimeRpc(target, 'orchestration.persistant.knowledgeCreate', {
            scope: 'shared',
            kind: 'lesson',
            title,
            body
          })
          return true
        } catch {
          toast.error(t('workBoard.knowledgeCreateFailed', 'Could not save knowledge.'))
          return false
        }
      }}
      onArchiveKnowledge={async (item) => {
        if (!target) {
          return
        }
        try {
          await callRuntimeRpc(target, 'orchestration.persistant.knowledgeArchive', {
            id: item.id,
            expectedRevision: item.revision
          })
        } catch {
          toast.error(t('workBoard.knowledgeArchiveFailed', 'Could not archive knowledge.'))
        }
      }}
    />
  )
}
