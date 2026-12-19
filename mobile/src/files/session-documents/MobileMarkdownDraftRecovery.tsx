import { useEffect, useMemo, useState } from 'react'
import { Copy, FileText, Trash2 } from 'lucide-react-native'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { discardRecoveredMarkdownDraft } from '../../drafts/document-edit-draft-rows'
import type { WorkspaceDraftScope } from '../../drafts/durable-draft-rows'
import {
  loadMissingMarkdownDrafts,
  type RecoveredMarkdownDraft
} from '../../drafts/markdown-draft-recovery'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

const DISCOVERY_RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const

export function MobileMarkdownDraftRecovery({
  hostId,
  executionHost,
  worktreeId,
  openMarkdownTabs,
  copyMarkdownText,
  showToast
}: WorkspaceDraftScope & {
  openMarkdownTabs: string
  copyMarkdownText: (text: string) => Promise<void>
  showToast: (message: string) => void
}) {
  const scope = useMemo(
    () => ({ hostId, executionHost, worktreeId }),
    [executionHost, hostId, worktreeId]
  )
  const t = useMobileTranslation()
  const [drafts, setDrafts] = useState<RecoveredMarkdownDraft[]>([])
  const [reviewing, setReviewing] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [discard, setDiscard] = useState<RecoveredMarkdownDraft | null>(null)
  const openTabIds = useMemo(() => openMarkdownTabs.split('\0'), [openMarkdownTabs])
  const missing = drafts.filter((draft) => !openTabIds.includes(draft.tabId))
  const selected = missing.find((draft) => draft.tabId === selectedId)

  useEffect(() => {
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined

    async function discover(attempt: number) {
      const loaded = await loadMissingMarkdownDrafts(scope, openTabIds).catch((error: unknown) => {
        console.warn('[markdown-drafts] Could not load saved edits', error)
        return undefined
      })
      if (!active) {
        return
      }
      if (loaded !== undefined) {
        setDrafts(loaded)
        return
      }
      const delay = DISCOVERY_RETRY_DELAYS_MS[attempt]
      if (delay !== undefined) {
        retry = setTimeout(() => void discover(attempt + 1), delay)
      }
    }

    void discover(0)
    return () => {
      active = false
      clearTimeout(retry)
    }
  }, [openTabIds, scope])

  function closeReview() {
    setReviewing(false)
    setSelectedId(null)
  }

  async function discardDraft(draft: RecoveredMarkdownDraft) {
    if (await discardRecoveredMarkdownDraft(scope, draft).catch(() => false)) {
      setDrafts((current) => current.filter((entry) => entry.tabId !== draft.tabId))
    } else {
      showToast(t('session.markdownRecovery.discardFailed', "Couldn't discard the saved edits"))
    }
  }

  if (!missing.length) {
    return null
  }
  const title = t('session.markdownRecovery.title', 'Recover note edits')
  return (
    <>
      <HostRouteNoticeBanner
        message={t('session.markdownRecovery.notice', 'Unsaved note edits are available')}
        action={{ label: title, onPress: () => setReviewing(true) }}
      />
      <ActionSheetModal
        visible={reviewing}
        title={selected?.path ?? title}
        centeredTitle
        onClose={closeReview}
        actions={
          selected
            ? [
                {
                  label: t('files.unsavedEditsOffer.copyMyEdits', 'Copy my edits'),
                  icon: Copy,
                  closeBeforePress: true,
                  onPress: () => void copyMarkdownText(selected.content)
                },
                {
                  label: t('files.unsavedEditsOffer.discard', 'Discard'),
                  icon: Trash2,
                  closeBeforePress: true,
                  onPress: () => setDiscard(selected)
                }
              ]
            : missing.map((draft) => ({
                id: draft.tabId,
                label: draft.path,
                icon: FileText,
                navigates: true,
                skipAutoClose: true,
                onPress: () => setSelectedId(draft.tabId)
              }))
        }
      />
      <ConfirmModal
        visible={discard !== null}
        title={t('session.markdownRecovery.discardTitle', 'Discard saved edits?')}
        message={discard?.path}
        confirmLabel={t('files.unsavedEditsOffer.discard', 'Discard')}
        onConfirm={() => {
          if (discard && missing.some((draft) => draft.tabId === discard.tabId)) {
            void discardDraft(discard)
          }
        }}
        onCancel={() => setDiscard(null)}
      />
    </>
  )
}
