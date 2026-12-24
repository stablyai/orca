import { useEffect, useRef, useState } from 'react'
import type { NotionGetTaskResult } from '../../../../shared/notion/notion-tasks'
import { useNotionTaskDetail } from '../task-page/notion/use-notion-tasks'
import type { QuiboNotionCard } from './QuiboTicketDescription'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketRef } from './use-quibo-ticket-drawer'

/** The Notion page of a ticket that was opened from its card. */
export function useNotionCard(
  ref: QuiboTicketRef,
  state: QuiboShellState,
  organisationId: string | undefined,
  reloads: number
): QuiboNotionCard | null {
  const task = ref.kind === 'notion' ? ref.task : null
  const { result, reload } = useNotionTaskDetail(
    state.target,
    null,
    task?.id ?? null,
    task?.organisationId ?? organisationId
  )
  // Reading again keeps the page on screen until the new answer.
  const [last, setLast] = useState<NotionGetTaskResult | null>(null)
  if (result && result !== last) {
    setLast(result)
  }
  const reloadRef = useRef(reload)
  useEffect(() => {
    reloadRef.current = reload
  })
  useEffect(() => {
    if (reloads > 0) {
      reloadRef.current()
    }
  }, [reloads])
  return ref.kind === 'notion'
    ? { task: ref.task, boardName: ref.boardName, result: result ?? last, retry: reload }
    : null
}
