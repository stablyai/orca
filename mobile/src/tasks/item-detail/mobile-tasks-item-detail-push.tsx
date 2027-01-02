import { useEffect, useState, type ReactNode } from 'react'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { SendTaskToBot } from '../../bots/send-to-bot/use-send-task-to-bot'
import type { StartWorkspaceActions } from '../workspace-creation/use-workspace-creation'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { LinearIssueChild } from '../mobile-tasks-provider-detail-types'
import { ProjectDraftPage } from '../project-board/project-draft-page'
import { createLinearSubIssueTask } from './mobile-tasks-item-mapping'
import { MobileTasksItemDetailPage } from './mobile-tasks-item-detail-page'

/** Pushes the tapped item's page over the list, and each sub-issue's over the list it was tapped in. */
export function MobileTasksItemDetailPush({
  model,
  workspaceCreation,
  sendToBot,
  draft,
  projectTitle,
  onDraftLeft,
  children
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  sendToBot: SendTaskToBot
  /** The open draft of a project board, which is no issue yet. */
  draft: GitHubProjectRow | null
  projectTitle: string | undefined
  onDraftLeft: () => void
  children: ReactNode
}) {
  const { actionItem, items, setActionItem, streamRows } = model
  // Items a sub-issue was opened from, under the open one.
  const [trail, setTrail] = useState<readonly ActionableTaskItem[]>([])
  if (!actionItem && trail.length > 0) {
    setTrail([])
  }
  const levels = actionItem ? [...trail, actionItem] : trail
  const openSubIssue = (child: LinearIssueChild) => {
    if (actionItem?.provider !== 'linear') {
      return
    }
    const listed = [...items, ...streamRows.flatMap((stream) => stream.items)].find(
      (item) => item.provider === 'linear' && item.source.id === child.id
    )
    setTrail(levels)
    setActionItem(
      listed?.provider === 'linear' ? listed : createLinearSubIssueTask(child, actionItem)
    )
  }
  const pushed = (depth: number, under: ReactNode): ReactNode => (
    <PushedItem
      item={levels[depth] ?? null}
      onLeft={() => {
        setTrail(levels.slice(0, Math.max(0, depth - 1)))
        setActionItem(levels[depth - 1] ?? null)
      }}
      under={under}
      page={(item, onBack) => (
        <MobileTasksItemDetailPage
          // A sub-issue's key can gain its workspace once it is read.
          key={item.provider === 'linear' ? item.source.id : item.key}
          model={model}
          workspaceCreation={workspaceCreation}
          sendToBot={sendToBot}
          item={item}
          onBack={onBack}
          onOpenSubIssue={openSubIssue}
          hasSubIssueOpen={levels.length > depth + 1}
          overSubIssues={(list) => pushed(depth + 1, list)}
        />
      )}
    />
  )
  return pushed(
    0,
    <PushedItem
      item={draft}
      onLeft={onDraftLeft}
      under={children}
      page={(shown, onBack) => (
        <ProjectDraftPage draft={shown} projectTitle={projectTitle} onBack={onBack} />
      )}
    />
  )
}

function PushedItem<Item>(props: {
  item: Item | null
  onLeft: () => void
  under: ReactNode
  page: (item: Item, onBack: () => void) => ReactNode
}) {
  const { item } = props
  const pager = useOptionPager<'item'>()
  const { open, close, closeThen, page } = pager
  // The page keeps drawing its item while it slides away after the selection cleared.
  const [shown, setShown] = useState(item)
  if (item && item !== shown) {
    setShown(item)
  }
  // Set from Back until the page has slid away; then the selection clears.
  const [leaving, setLeaving] = useState(false)
  const opened = item !== null && !leaving
  useEffect(() => {
    if (leaving) {
      return
    }
    if (opened && page === null) {
      open('item')
    } else if (!opened && page !== null) {
      close()
    }
  }, [close, leaving, open, opened, page])
  const back = () => {
    setLeaving(true)
    closeThen(() => {
      setLeaving(false)
      props.onLeft()
    })
  }
  return (
    <OptionPager
      fill
      pager={pager}
      main={props.under}
      page={page !== null && shown ? props.page(shown, back) : null}
    />
  )
}
