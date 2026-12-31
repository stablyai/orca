import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
  const levelsRef = useRef(levels)
  useLayoutEffect(() => {
    levelsRef.current = levels
  })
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
  const pushed = (depth: number, under: ReactNode, onBackUnder?: () => void): ReactNode => (
    <PushedItem
      item={levels[depth] ?? null}
      onBackUnder={onBackUnder}
      onLeft={() => {
        const left = levelsRef.current.slice(0, depth)
        // The level under it can have gone first.
        if (levelsRef.current.length > depth) {
          levelsRef.current = left
          setTrail(left.slice(0, -1))
          setActionItem(left.at(-1) ?? null)
        }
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
          overSubIssues={(list, onBackUnder) => pushed(depth + 1, list, onBackUnder)}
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
  /** Back pressed again while this page still slides away: the page under it goes too. */
  onBackUnder?: () => void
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
  // The page under it can finish leaving first and take this one along mid-slide.
  const leaves = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    leaves.current = leaving ? props.onLeft : null
  })
  useEffect(() => () => leaves.current?.(), [])
  const back = () => {
    if (leaving) {
      props.onBackUnder?.()
      return
    }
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
