import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { type ComponentProps, useMemo, useRef, useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { MarkdownLinkHandlerContext } from '../../components/markdown/links/markdown-link-handler'
import { MobileFileMarkdownPreview } from '../markdown/MobileFileMarkdownPreview'
import { MobileRichMarkdownEditor } from '../../components/rich-markdown/MobileRichMarkdownEditor'
import { markdownReaderStatusText } from './mobile-markdown-reader-status'
import type { MobilePalette } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import type { SupportedUiLocale } from '../../../../src/shared/i18n/ui-locale'
import { stylesSheet } from '../../session/mobile-session-styles'
import type { MarkdownDocState } from './session-document-state'
import { useFilesComputerName } from '../changed-on-computer'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { Presence } from '../../components/motion/AutoHeight'
import {
  useDocumentEditDraft,
  type DocumentEditDraftOffer
} from '../../drafts/use-document-edit-draft'
import { documentEditDraftOfferText } from '../../drafts/DocumentEditDraftOfferBar'
import { MobileMarkdownNoteBar, type MobileMarkdownNoteBarProps } from './MobileMarkdownNoteBar'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { openExternalLink } from '../../platform/external-links/external-link'
import { useMobileSessionMarkdownFileLinkOpener } from '../markdown/use-mobile-markdown-file-link-opener'
import { loadMarkdownPreviewImage } from '../markdown/mobile-markdown-image-source'
import {
  getDocumentEditDraftSnapshot,
  markdownTabDraftKey
} from '../../drafts/document-edit-draft-rows'
import {
  collectOrphanedMarkdownDrafts,
  matchOrphanedMarkdownDraftByBaseHash,
  type OrphanedMarkdownDraft
} from './orphaned-markdown-draft-tabs'
import { triggerError } from '../../platform/haptics/haptics'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { LoadedContent } from '../../components/motion/LoadedContent'

type ReadyMarkdownDoc = Extract<MarkdownDocState, { status: 'ready' }>

export type MobileSessionMarkdownPaneController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'tabState'
  | 'documents'
  | 'sheets'
  | 'feedback'
  | 'tabApplication'
  | 'documentReaders'
  | 'markdownActions'
>

export function MobileSessionMarkdownPane({
  controller,
  tab,
  executionHost,
  onOpenLink,
  keyboardLift
}: {
  controller: MobileSessionMarkdownPaneController
  tab: Extract<MobileSessionTab, { type: 'markdown' }>
  executionHost?: ExecutionHostId
  onOpenLink?: (url: string) => void
  keyboardLift: number
}) {
  const { client } = controller.connection
  const { hostId, worktreeId } = controller.route
  const { orphanedMarkdownTabIds, persistedOrphanedDrafts } = controller.tabApplication
  const orphanedDrafts = useMemo(
    () =>
      collectOrphanedMarkdownDrafts({
        scope: { hostId, executionHost, worktreeId },
        sessionTabs: controller.tabState.sessionTabs,
        markdownDocs: controller.documents.markdownDocs,
        orphanedTabIds: orphanedMarkdownTabIds,
        persistedDrafts: persistedOrphanedDrafts
      }),
    [
      controller.documents.markdownDocs,
      controller.tabState.sessionTabs,
      executionHost,
      hostId,
      orphanedMarkdownTabIds,
      persistedOrphanedDrafts,
      worktreeId
    ]
  )
  return (
    <MarkdownReader
      tab={tab}
      session={{ client, hostId, executionHost, worktreeId }}
      doc={controller.documents.markdownDocs.get(tab.id)}
      previewOpen={controller.sheets.markdownPreviewTarget?.tabId === tab.id}
      closePreview={() => controller.sheets.setMarkdownPreviewTarget(null)}
      connected={controller.connection.connState === 'connected'}
      orphaned={orphanedMarkdownTabIds.has(tab.id)}
      orphanedDrafts={orphanedDrafts}
      onRefresh={() => void controller.documentReaders.readMarkdownTab(tab)}
      onChange={(content) => controller.markdownActions.updateMarkdownLocalContent(tab.id, content)}
      onSave={(overwrite) => void controller.markdownActions.saveMarkdownTab(tab, { overwrite })}
      onCopy={(text) => void controller.markdownActions.copyMarkdownText(text)}
      onDiscard={() => controller.markdownActions.discardMarkdownLocalContent(tab)}
      onDiscardOffer={() => controller.tabApplication.forgetIndexedMarkdownDraft(tab.id)}
      onDiscardOrphanedDraft={(draft) => {
        if (draft.isLiveDirty) {
          const orphanTab = controller.tabState.sessionTabs.find(
            (candidate) => candidate.type === 'markdown' && candidate.id === draft.tabId
          )
          if (orphanTab?.type === 'markdown') {
            controller.markdownActions.discardMarkdownLocalContent(orphanTab)
            return
          }
        }
        void controller.tabApplication
          .discardOrphanedMarkdownDraft(
            draft.tabId,
            !draft.isLiveDirty && draft.savedAt > 0 && draft.baseHash ? draft : undefined
          )
          .then((ok) => ok || triggerError())
      }}
      onOpenLink={onOpenLink}
      onOpenFileFailed={controller.feedback.showToast}
      keyboardLift={keyboardLift}
    />
  )
}

// Nothing floats over the note: its next step waits at the foot while the keyboard is down.
export function MarkdownReader({
  tab,
  session,
  doc,
  previewOpen,
  closePreview,
  connected,
  orphaned = false,
  orphanedDrafts,
  onRefresh,
  onChange,
  onSave,
  onCopy,
  onDiscard,
  onDiscardOffer,
  onDiscardOrphanedDraft,
  onOpenLink,
  onOpenFileFailed,
  keyboardLift
}: {
  tab: { id: string; title?: string; relativePath: string; filePath?: string }
  session: {
    client: MobileFilePreviewRpcSender | null
    hostId: string
    executionHost?: ExecutionHostId
    worktreeId: string
  }
  doc: MarkdownDocState | undefined
  previewOpen: boolean
  closePreview: () => void
  connected: boolean
  orphaned?: boolean
  orphanedDrafts?: readonly OrphanedMarkdownDraft[]
  onRefresh: () => void
  onChange: (content: string) => void
  onSave: (overwrite: boolean) => void
  onCopy: (text: string) => void
  onDiscard: () => void
  onDiscardOffer?: () => void
  onDiscardOrphanedDraft?: (draft: OrphanedMarkdownDraft) => void
  onOpenLink?: (url: string) => void
  onOpenFileFailed: (message: string) => void
  /** The session's keyboard lift, which leaves out the safe area under the content. */
  keyboardLift: number
}) {
  const { client, hostId, executionHost, worktreeId } = session
  const documentId = tab.id
  const documentPath = tab.relativePath
  const draftLocation = useMemo(
    () => ({
      scope: { hostId, executionHost, worktreeId },
      tabId: documentId,
      title: tab.title ?? '',
      relativePath: documentPath,
      filePath: tab.filePath ?? ''
    }),
    [documentId, documentPath, executionHost, hostId, tab.filePath, tab.title, worktreeId]
  )
  const draftKey = markdownTabDraftKey(draftLocation.scope, documentId)
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const computer = useFilesComputerName(hostId)
  const intlLocale = intlLocaleFor(locale)
  const insets = useSafeAreaInsets()
  const workspaceRouter = useWorkspaceRouteHandoff()
  const handleOpenLink = (url: string): void => {
    if (/^mailto:/i.test(url.trim()) || !onOpenLink) {
      void openExternalLink(url)
      return
    }
    onOpenLink(url)
  }
  const openFile = useMobileSessionMarkdownFileLinkOpener({
    client,
    hostId,
    executionHost,
    worktreeId,
    documentPath,
    pushPreviewRoute: workspaceRouter.push,
    onOpenFailed: onOpenFileFailed
  })
  const loadImageSource = (path: string) =>
    loadMarkdownPreviewImage(client, worktreeId, documentPath, path)
  const [editing, setEditing] = useState(false)
  const [fallbackSavedAt] = useState(() => Date.now())
  const ready = doc?.status === 'ready' ? doc : null
  const persistedSelfDraft = orphaned
    ? (orphanedDrafts?.find((draft) => draft.tabId === documentId) ?? null)
    : null
  const editDraft = useDocumentEditDraft({
    draftKey,
    markdown: draftLocation,
    base: ready?.content ?? null,
    editable: !orphaned && ready?.editable === true,
    live: ready?.localContent ?? '',
    onRestore: onChange
  })
  const matchedOrphanedDraft = useMemo(
    () =>
      !orphaned &&
      ready !== null &&
      !ready.isDirty &&
      !editDraft.offer &&
      editDraft.ready &&
      orphanedDrafts &&
      orphanedDrafts.length > 0
        ? matchOrphanedMarkdownDraftByBaseHash(ready.content, orphanedDrafts, editDraft.baseHash)
        : null,
    [editDraft.baseHash, editDraft.offer, editDraft.ready, orphaned, orphanedDrafts, ready]
  )

  const orphanedSelfDraft = orphaned && !ready ? persistedSelfDraft : null
  if (!orphanedSelfDraft) {
    if (!doc || doc.status === 'loading') {
      return (
        <MobileStateView loading title={t('session.markdownReader.loading', 'Loading document…')} />
      )
    }
    if (doc.status === 'error') {
      return <MobileLoadErrorState error={doc.message} onRetry={onRefresh} />
    }
  }

  const slotDraft = orphaned ? getDocumentEditDraftSnapshot(draftKey) : null
  const externalDraft = persistedSelfDraft ?? matchedOrphanedDraft
  const bar =
    externalDraft && (!ready || (!editDraft.offer && !ready.isDirty))
      ? offerBar(
          {
            content: externalDraft.content,
            baseHash: externalDraft.baseHash,
            savedAt: externalDraft.savedAt || fallbackSavedAt,
            baseMatches: false,
            closed: orphaned
          },
          t,
          intlLocale,
          colors,
          {
            onDiscard: () => onDiscardOrphanedDraft?.(externalDraft),
            onRestore: () => {},
            onCopy: () => onCopy(externalDraft.content)
          }
        )
      : editDraft.offer
        ? offerBar({ ...editDraft.offer, closed: orphaned }, t, intlLocale, colors, {
            onDiscard: () => {
              // With an older draft behind the offer the tab stays, showing that one next.
              if (orphaned && !editDraft.offer?.older && onDiscardOrphanedDraft) {
                onDiscardOrphanedDraft({
                  tabId: documentId,
                  title: tab.title ?? '',
                  relativePath: documentPath,
                  filePath: tab.filePath ?? '',
                  refreshedAt: 0,
                  content: editDraft.offer!.content,
                  baseHash: editDraft.offer!.baseHash,
                  savedAt: editDraft.offer!.savedAt
                })
                return
              }
              editDraft.discardOffer()
              onDiscardOffer?.()
            },
            onRestore: editDraft.restore,
            onCopy: () => onCopy(editDraft.offer?.content ?? '')
          })
        : orphaned && ready?.isDirty
          ? offerBar(
              {
                content: ready.localContent,
                baseHash: slotDraft?.baseHash ?? '',
                savedAt: slotDraft?.savedAt ?? fallbackSavedAt,
                baseMatches: false,
                closed: true
              },
              t,
              intlLocale,
              colors,
              { onDiscard, onRestore: () => {}, onCopy: () => onCopy(ready.localContent) }
            )
          : !orphaned && ready
            ? noteBar(ready, t, locale, computer, colors, { onSave, onDiscard, onRefresh })
            : null

  const content = orphanedSelfDraft ? orphanedSelfDraft.content : ready!.localContent
  return (
    <LoadedContent style={styles.markdownEditor}>
      <MobileRichMarkdownEditor
        key={documentId}
        content={content}
        savedFrom={ready?.savedFrom}
        editable={!orphaned && ready !== null && ready.editable && !ready.saving}
        onChange={onChange}
        onOpenLink={handleOpenLink}
        onOpenFile={openFile}
        loadImageSource={loadImageSource}
        // Same sum as the terminal dock: the lift plus the safe area it leaves out.
        formatRowBottom={keyboardLift + insets.bottom}
        onEditingChange={setEditing}
      />
      <Presence>{bar && !editing ? <MobileMarkdownNoteBar {...bar} /> : null}</Presence>
      {/* Preview the live draft without remounting the editor or reading an older copy from disk. */}
      <MarkdownPreviewDrawer
        key={draftKey}
        visible={previewOpen}
        onClose={closePreview}
        title={tab.title || documentPath}
        content={content}
        relativePath={documentPath}
        truncated={ready?.truncated === true}
        byteLength={ready?.byteLength ?? 0}
        client={client}
        connected={connected}
        worktreeId={worktreeId}
        onOpenLink={handleOpenLink}
        onOpenFile={openFile}
      />
    </LoadedContent>
  )
}

function MarkdownPreviewDrawer({
  visible,
  onClose,
  title,
  onOpenLink,
  onOpenFile,
  ...preview
}: Omit<ComponentProps<typeof MobileFileMarkdownPreview>, 'mode' | 'onOpenFile' | 'onOpenMail'> & {
  visible: boolean
  onClose: () => void
  title: string
  onOpenLink: (url: string) => void
  onOpenFile: (path: string, anchor?: string) => void
}) {
  // Link actions can present another modal. Wait until the drawer has unmounted on iOS.
  const pending = useRef<(() => void) | null>(null)
  const afterClose = (action: () => void) => {
    pending.current = action
    onClose()
  }
  const openAfterClose = (url: string) => afterClose(() => onOpenLink(url))
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={() => {
        const action = pending.current
        pending.current = null
        action?.()
      }}
      fillAvailable
      contentScrollable={false}
    >
      <SheetHeader title={title} onClose={onClose} />
      <MarkdownLinkHandlerContext value={openAfterClose}>
        <MobileFileMarkdownPreview
          {...preview}
          mode="preview"
          sessionDraft
          onOpenMail={openAfterClose}
          onOpenFile={(path, anchor) => afterClose(() => onOpenFile(path, anchor))}
        />
      </MarkdownLinkHandlerContext>
    </BottomDrawer>
  )
}

function noteBar(
  doc: ReadyMarkdownDoc,
  t: Translate,
  locale: SupportedUiLocale,
  computer: string | null,
  colors: MobilePalette,
  actions: { onSave: (overwrite: boolean) => void; onDiscard: () => void; onRefresh: () => void }
): MobileMarkdownNoteBarProps | null {
  const status = markdownReaderStatusText(doc, t, locale, computer)
  const reason = status
    ? {
        text: status,
        color: doc.saveError ? colors.statusRed : doc.conflict ? colors.statusAmberText : undefined
      }
    : undefined
  if (doc.isDirty || doc.saving) {
    return {
      reason,
      quiet: {
        label: t('session.markdownReader.discard', 'Discard'),
        disabled: doc.saving,
        onPress: actions.onDiscard
      },
      primary: {
        id: doc.conflict ? 'overwrite' : 'save',
        label: doc.conflict
          ? t('files.filePreviewScreen.overwrite', 'Overwrite')
          : t('common.save', 'Save'),
        pending: doc.saving,
        disabled: !doc.editable,
        onPress: () => actions.onSave(doc.conflict === true)
      }
    }
  }
  if (!reason) {
    return null
  }
  // Only a change on the computer has a next step here; read-only and truncated notes just say so.
  return doc.stale || doc.conflict
    ? {
        reason,
        primary: {
          id: 'refresh',
          label: t('common.refresh', 'Refresh'),
          secondary: true,
          onPress: actions.onRefresh
        }
      }
    : { reason }
}

function offerBar(
  offer: DocumentEditDraftOffer & { closed?: boolean },
  t: Translate,
  intlLocale: string,
  colors: MobilePalette,
  actions: { onDiscard: () => void; onRestore: () => void; onCopy: () => void }
): MobileMarkdownNoteBarProps {
  return {
    reason: {
      text: documentEditDraftOfferText(offer, t, intlLocale),
      color: offer.baseMatches ? undefined : colors.statusAmberText
    },
    quiet: { label: t('files.unsavedEditsOffer.discard', 'Discard'), onPress: actions.onDiscard },
    primary: offer.baseMatches
      ? {
          id: `restore:${offer.savedAt}`,
          label: t('files.unsavedEditsOffer.restore', 'Restore'),
          onPress: actions.onRestore
        }
      : {
          id: `copy:${offer.savedAt}`,
          label: t('files.unsavedEditsOffer.copyMyEdits', 'Copy my edits'),
          onPress: actions.onCopy
        }
  }
}
