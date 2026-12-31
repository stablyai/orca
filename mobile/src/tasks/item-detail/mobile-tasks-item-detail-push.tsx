import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import {
  NothingPicked,
  OwnList,
  PickedInList,
  useFirstBeside,
  useListBeside,
  type OwnListBeside
} from '../../layout/list-beside'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { SendTaskToBot } from '../../bots/send-to-bot/use-send-task-to-bot'
import type { StartWorkspaceActions } from '../workspace-creation/use-workspace-creation'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { LinearIssueChild } from '../mobile-tasks-provider-detail-types'
import { ProjectDraftPage } from '../project-board/project-draft-page'
import { taskItemIdentity } from './github-task-identity'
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
  const { actionItem, items, setActionItem, streamRows, unasked } = model
  const list = useListBeside()
  // Items a sub-issue was opened from, under the open one. Another one picked beside them has none.
  const [trail, setTrail] = useState<Trail>(NO_TRAIL)
  if (trail.top !== null && trail.top !== linearId(actionItem)) {
    setTrail(NO_TRAIL)
  }
  const levels = actionItem
    ? [...(trail.top === linearId(actionItem) ? trail.under : []), actionItem]
    : []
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
    setTrail({ under: levels, top: child.id })
    setActionItem(
      listed?.provider === 'linear' ? listed : createLinearSubIssueTask(child, actionItem)
    )
  }
  const picked = levels[0] ? taskItemIdentity(levels[0]) : null
  const open = picked ?? draft?.id ?? null
  const firstItem = firstOpenable(model)
  const [dropped, setDropped] = useState(false)
  if (dropped && !list.beside && open !== null) {
    setDropped(false)
  }
  const touch = useFirstBeside(list, {
    unasked,
    picked: open,
    first: firstItem && taskItemIdentity(firstItem),
    of: model.tasksView,
    show: () => {
      setActionItem(firstItem)
    },
    drop: () => {
      setDropped(true)
      setActionItem(null)
    }
  })
  // Beside the list one is picked over the other, which then would lie under it.
  useEffect(() => {
    if (list.beside && picked !== null) {
      onDraftLeft()
    }
  }, [list.beside, onDraftLeft, picked])
  useEffect(() => {
    if (list.beside && draft) {
      setActionItem(null)
    }
  }, [draft, list.beside, setActionItem])
  const besideList = { list, atOnce: list.beside || dropped, onTouch: touch }
  const pushed = (depth: number, under: ReactNode, onBackUnder?: () => void): ReactNode => (
    <PushedItem
      {...(depth === 0 && besideList)}
      item={levels[depth] ?? null}
      onBackUnder={onBackUnder}
      onLeft={() => {
        const left = levelsRef.current.slice(0, depth)
        // The level under it can have gone first.
        if (levelsRef.current.length > depth) {
          levelsRef.current = left
          setTrail({ under: left.slice(0, -1), top: linearId(left.at(-1)) })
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
          besideList={list.beside}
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
      {...besideList}
      item={draft}
      onLeft={onDraftLeft}
      under={
        <OwnList
          list={list}
          picked={open}
          empty={
            isReading(model) ? null : (
              <NothingPicked
                hasRows={model.tasksView === 'board' || model.displayedEntries.length > 0}
              />
            )
          }
        >
          {children}
        </OwnList>
      }
      page={(shown, onBack) => (
        <ProjectDraftPage draft={shown} projectTitle={projectTitle} onBack={onBack} />
      )}
    />
  )
}

type Trail = { under: readonly ActionableTaskItem[]; top: string | null }
const NO_TRAIL: Trail = { under: [], top: null }

// Only Linear's issues have sub-issues.
const linearId = (item: ActionableTaskItem | null | undefined): string | null =>
  item?.provider === 'linear' ? item.source.id : null

const isReading = (model: ConnectionPresentationModel) => model.loading || model.revalidating

/** The first task with a page of its own, once the whole list is there; a board has no first. */
function firstOpenable(model: ConnectionPresentationModel): ActionableTaskItem | null {
  for (const entry of model.tasksView === 'board' || isReading(model)
    ? []
    : model.displayedEntries) {
    if (entry.type === 'item' && entry.item.provider !== 'gitlabTodo') {
      return entry.item
    }
  }
  return null
}

function PushedItem<Item>(props: {
  /** Set where the list can stand beside the item. */
  list?: OwnListBeside
  /** It comes and goes without the slide. */
  atOnce?: boolean
  onTouch?: () => void
  item: Item | null
  onLeft: () => void
  /** Back pressed again while this page still slides away: the page under it goes too. */
  onBackUnder?: () => void
  under: ReactNode
  /** `onBack` is null while the list is there beside it. */
  page: (item: Item, onBack: (() => void) | null) => ReactNode
}) {
  const { item, list, atOnce = false } = props
  const pager = useOptionPager<'item'>()
  const { open, show, forget, close, closeThen, page } = pager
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
      const enter = atOnce ? show : open
      enter('item')
    } else if (!opened && page !== null) {
      const leave = atOnce ? forget : close
      leave()
    }
  }, [atOnce, close, forget, leaving, open, opened, page, show])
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
    if (list?.showList) {
      list.showList()
      return
    }
    setLeaving(true)
    closeThen(() => {
      setLeaving(false)
      props.onLeft()
    })
  }
  const drawn = page !== null && shown && !(atOnce && item === null)
  return (
    <OptionPager
      fill
      pager={pager}
      beside={list?.beside}
      main={props.under}
      page={
        drawn ? (
          <PickedInList list={list} onTouch={props.onTouch}>
            {props.page(shown, list?.beside ? null : back)}
          </PickedInList>
        ) : null
      }
    />
  )
}
