import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  notionAddTaskComment,
  notionUpdateTaskStatus
} from '@/runtime/notion/runtime-notion-client'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NotionTaskStatusChoice } from '../../../../../shared/notion/notion-write-back'

function failed(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : 'Could not reach Notion.' }
}

export function useNotionWriteBack(
  target: RuntimeClientTarget,
  repoId: string | null,
  pageId: string,
  onStatusSaved: (status: NotionTaskStatusChoice) => void
): {
  statusPending: boolean
  updateStatus: (optionId: string) => Promise<void>
  addComment: (body: string) => Promise<boolean>
} {
  const [statusPending, setStatusPending] = useState(false)
  const inFlight = useRef(false)

  return {
    statusPending,
    updateStatus: async (optionId) => {
      if (inFlight.current) {
        return
      }
      inFlight.current = true
      setStatusPending(true)
      const result = await notionUpdateTaskStatus(target, { repoId, pageId, optionId }).catch(
        failed
      )
      inFlight.current = false
      setStatusPending(false)
      if (result.ok) {
        onStatusSaved(result.status)
      } else {
        toast.error(result.error)
      }
    },
    addComment: async (body) => {
      const result = await notionAddTaskComment(target, { pageId, body }).catch(failed)
      if (result.ok) {
        toast.success(
          translate('auto.components.TaskPage.notionCommentAdded', 'Comment added to Notion.')
        )
      } else {
        toast.error(result.error)
      }
      return result.ok
    }
  }
}
