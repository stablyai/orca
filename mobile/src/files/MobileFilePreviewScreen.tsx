import { previewError, type MobileFilePreviewResult } from './preview/mobile-file-preview-response'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { focusManager } from '@tanstack/react-query'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { getWorktreeLabel } from '../worktree/row-presentation/worktree-label'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { keepFilePreview, readKeptFilePreview } from './preview/kept-file-previews'
import { useMobileFilePreviewLoad } from './preview/use-mobile-file-preview-load'
import { usePreviewUnlessConnecting } from './preview/use-preview-unless-connecting'
import { useMobileFilePreviewRetry } from './preview/use-mobile-file-preview-retry'
import { loadMobileFilePreview } from './preview/mobile-file-preview-request'
import { MobileFilePreviewDiscardModal } from './preview/MobileFilePreviewDiscardModal'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { RouteOfflineBanner } from '../components/host-connection/RouteOfflineBanner'
import { MobileFilePreviewBody } from './preview/MobileFilePreviewBody'
import { usePreviewSourceMode } from './preview/documents/MobilePreviewSourceTabs'
import { MobileFilePreviewHeader } from './preview/MobileFilePreviewHeader'
import { useMobileFilePreviewShare } from './preview/use-mobile-file-preview-share'
import {
  displayNameFromPreviewPath,
  type MobileFilePreviewRouteState
} from './preview/mobile-file-preview-route'
import { previewSourceFromRoute, sourceKeyForPreview } from './preview/mobile-file-preview-source'
import { normalizeMobileFilePreviewLineColumn } from './preview/mobile-file-preview-line-column'
import {
  hasUnsavedMobileFilePreviewDraft,
  isEditableMobileFilePreview,
  previewWithSavedText,
  shouldKeepDirtyDraftOnPreviewLoadResult
} from './preview/mobile-file-preview-editability'
import { MOBILE_FILE_WRITE_RUNTIME_CAPABILITY } from '#shared/file-write/file-write-disk-precondition'
import { MOBILE_STAGED_FILE_SAVE_RUNTIME_CAPABILITY } from '#shared/file-write/staged-file-save'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useMobileFilePreviewSave } from './preview/use-mobile-file-preview-save'
import { MobileFilePreviewConflictBar } from './preview/MobileFilePreviewConflictBar'
import {
  MobileFilePreviewPlaceContext,
  useMobileFilePreviewPlace
} from './preview/mobile-file-preview-place'
import { filePreviewStylesSheet } from './preview/mobile-file-preview-styles'
import { useMobileFilePreviewBack } from './preview/use-mobile-file-preview-back'
import {
  filePreviewEditDraftKey,
  MobileFilePreviewEditDraft
} from './preview/MobileFilePreviewEditDraft'
import { dropDocumentEditDraft } from '../drafts/document-edit-draft-rows'
import { useThemedStyles } from '../theme/themed-styles'

import { MobileChatAttachmentRoute } from './attachments/MobileChatAttachmentRoute'
import { askableRead } from '../query/askable-reads'
import { LoadedContent } from '../components/motion/LoadedContent'

type Props = {
  route: MobileFilePreviewRouteState
}

export const MobileFilePreviewScreen = ({ route }: Props) =>
  route.ok && route.params.source === 'chatAttachment' ? (
    <MobileChatAttachmentRoute key={JSON.stringify(route.params)} params={route.params} />
  ) : (
    <WorkspaceFilePreviewScreen route={route} />
  )

function WorkspaceFilePreviewScreen({ route }: Props) {
  const executionHost = useWorkspaceExecutionHost()
  const documentKey = JSON.stringify(
    route.ok
      ? [
          route.params.hostId,
          executionHost,
          sourceKeyForPreview(previewSourceFromRoute(route.params))
        ]
      : ['invalid', route.message]
  )
  return <MobileFilePreviewDocument key={documentKey} route={route} routeKey={documentKey} />
}

function MobileFilePreviewDocument({ route, routeKey }: Props & { routeKey: string }) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  // Use the shared route handoff to keep this screen within the bundle asset budget.
  const router = useWorkspaceRouteHandoff()
  const previewParams = route.ok ? route.params : null
  const { client, state: connState, pairedHostState } = useWorkspaceClient(previewParams?.hostId)
  // A worktree file seen a moment ago is drawn while it is read again; an artifact's text opens in the editor.
  const [keptPreview] = useState(() =>
    previewParams && previewParams.source !== 'terminalArtifact'
      ? readKeptFilePreview(routeKey)
      : null
  )
  const showsKeptRef = useRef(keptPreview !== null)
  // The pending read repeats one this screen already holds, so its failure leaves the file shown.
  const rereadRef = useRef(false)
  const [loadedPreview, setPreview] = useState<MobileFilePreviewResult>(
    () =>
      keptPreview?.preview ??
      (route.ok
        ? { status: 'loading', message: t('files.filePreviewScreen.loading', 'Loading preview...') }
        : previewError(route.message))
  )
  const preview = usePreviewUnlessConnecting(loadedPreview, {
    hostId: previewParams?.hostId,
    state: connState,
    pairedHostState
  })
  const [readAt, setReadAt] = useState<number | null>(keptPreview?.readAt ?? null)
  const draftSourceKeyRef = useRef<string | null>(null)
  const routePreviewSource = useMemo(
    () => (previewParams ? previewSourceFromRoute(previewParams) : null),
    [previewParams]
  )
  const [previewSource, setPreviewSource] = useState(routePreviewSource)
  const previewSourceKey = useMemo(() => sourceKeyForPreview(previewSource), [previewSource])
  const routePreviewSourceKey = useMemo(
    () => sourceKeyForPreview(routePreviewSource),
    [routePreviewSource]
  )
  const routeRef = useRef(route)
  const previewSourceKeyRef = useRef(previewSourceKey)
  // Grant-only refreshes keep the source key, so loads read the source here instead of re-running.
  const previewSourceRef = useRef(previewSource)
  const previewLoadRevisionRef = useRef(0)
  const lineColumn = useMemo(
    () =>
      previewParams
        ? normalizeMobileFilePreviewLineColumn(previewParams.line, previewParams.column)
        : null,
    [previewParams]
  )

  // Re-seed by source key so same-file re-renders keep any refreshed terminal artifact grant intact.
  const [seededRouteSourceKey, setSeededRouteSourceKey] = useState(routePreviewSourceKey)
  if (seededRouteSourceKey !== routePreviewSourceKey) {
    setSeededRouteSourceKey(routePreviewSourceKey)
    setPreviewSource(routePreviewSource)
  }

  useEffect(() => {
    routeRef.current = route
    previewSourceKeyRef.current = previewSourceKey
    previewSourceRef.current = previewSource
  })

  const routeWritesFiles = useRouteCapability(MOBILE_FILE_WRITE_RUNTIME_CAPABILITY)
  const routeSupportsStagedSaves = useRouteCapability(MOBILE_STAGED_FILE_SAVE_RUNTIME_CAPABILITY)
  const [editRequested, setEditRequested] = useState(false)
  const { handover, keepPlace } = useMobileFilePreviewPlace(lineColumn)
  const isArtifact = previewSource?.source === 'terminalArtifact'
  const draftLoaded = draftSourceKeyRef.current === previewSourceKey
  const canEdit =
    previewSource !== null &&
    draftLoaded &&
    isEditableMobileFilePreview(
      preview,
      previewSource.source === 'terminalArtifact'
        ? previewSource.readOnly === true
        : !routeWritesFiles
    )
  const isMarkdownPreview = preview.status === 'ready' && preview.kind === 'markdown'
  // Rendered Markdown artifacts open to read (with an Edit button); plain text artifacts open in the editor.
  const editing = canEdit && ((isArtifact && !isMarkdownPreview) || editRequested)
  const onSaved = useCallback(
    (fileText: string, draftUnchanged: boolean) => {
      setPreview((current) => previewWithSavedText(current, fileText))
      // Typing during the save keeps the editor open on the newer draft.
      if (draftUnchanged) {
        keepPlace()
        setEditRequested(false)
      }
    },
    [keepPlace]
  )
  const {
    draftContent,
    setDraftContent,
    savedContent,
    draftContentRef,
    savedContentRef,
    conflict,
    saveError,
    setSaveError,
    saving,
    acceptLoaded,
    revertDraft,
    save
  } = useMobileFilePreviewSave({
    client,
    source: previewSource,
    canWrite: editing && draftLoaded,
    supportsStagedSave: routeSupportsStagedSaves,
    onSourceRefreshed: setPreviewSource,
    onSaved
  })

  const loadPreview = useCallback(async () => {
    const revision = ++previewLoadRevisionRef.current
    const loadRoute = routeRef.current
    const loadSourceKey = previewSourceKey
    const loadSource = previewSourceRef.current
    const isCurrent = () =>
      revision === previewLoadRevisionRef.current && previewSourceKeyRef.current === loadSourceKey
    if (!loadRoute.ok || !loadSource || loadSourceKey !== routePreviewSourceKey) {
      setPreview(previewError(loadRoute.ok ? '' : loadRoute.message))
      return
    }
    const savedAtStart = savedContentRef.current
    // Words typed or saved during the read are newer than its answer.
    const keepsDraft = () =>
      draftSourceKeyRef.current === previewSourceKey &&
      (draftContentRef.current !== savedContentRef.current ||
        savedContentRef.current !== savedAtStart)
    if (!client || connState !== 'connected') {
      if (keepsDraft()) {
        setSaveError(translate('common.waitingForHost', 'Waiting for your computer…'))
        return
      }
      if (showsKeptRef.current) {
        return
      }
      setPreview({
        status: 'waiting',
        message: translate('common.waitingForHost', 'Waiting for your computer…'),
        reconnect: true
      })
      return
    }
    if (!keepsDraft() && !showsKeptRef.current) {
      setPreview({
        status: 'loading',
        message: translate('files.filePreviewScreen.loading', 'Loading preview...')
      })
    }
    setSaveError('')
    try {
      const result = await askableRead(() =>
        loadMobileFilePreview(client, loadSource, undefined, {
          isCurrent,
          onTerminalArtifactSourceRefreshed: (source) => {
            if (isCurrent()) {
              previewSourceRef.current = source
              setPreviewSource(source)
            }
          },
          refreshGrant: true
        })
      )
      if (!isCurrent()) {
        return
      }
      const failedReread = rereadRef.current && result.status === 'error'
      rereadRef.current = false
      showsKeptRef.current = false
      if (shouldKeepDirtyDraftOnPreviewLoadResult(keepsDraft(), result)) {
        setSaveError(result.message)
        return
      }
      // A refreshed preview can become truncated or binary while this editor owns a dirty draft.
      if (keepsDraft() || failedReread) {
        return
      }
      const loadedContent =
        result.status === 'ready' && result.kind !== 'image' && result.kind !== 'media'
          ? result.content
          : result.status === 'empty'
            ? ''
            : null
      if (loadedContent !== null) {
        acceptLoaded(loadedContent)
        draftSourceKeyRef.current = previewSourceKey
      }
      setReadAt(Date.now())
      setPreview(result)
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      // The line went while the kept file was read again: it stays, and the reconnect reads it.
      if (showsKeptRef.current && client.getState() !== 'connected') {
        return
      }
      const reread = rereadRef.current
      rereadRef.current = false
      showsKeptRef.current = false
      const message = err instanceof Error ? err.message : null
      if (keepsDraft()) {
        setSaveError(
          message ?? translate('files.filePreviewScreen.loadFailed', 'Unable to load preview')
        )
        return
      }
      if (!reread) {
        setPreview(previewError(message ?? ''))
      }
    }
  }, [
    acceptLoaded,
    client,
    connState,
    draftContentRef,
    previewSourceKey,
    routePreviewSourceKey,
    savedContentRef,
    setSaveError
  ])

  useMobileFilePreviewLoad(routeKey, preview, loadPreview, previewLoadRevisionRef, showsKeptRef)
  // The file may have changed while the app was away.
  const readAgain = useEffectEvent(() => {
    const held = loadedPreview.status === 'ready' || loadedPreview.status === 'empty'
    if (held && !isArtifact && draftContentRef.current === savedContentRef.current) {
      // A return during the first read of a kept file does not make that read a repeat.
      rereadRef.current ||= !showsKeptRef.current
      showsKeptRef.current = true
      void loadPreview()
    }
  })
  useEffect(() => focusManager.subscribe((focused) => void (focused && readAgain())), [])
  useEffect(() => {
    if (!isArtifact && (!showsKeptRef.current || rereadRef.current)) {
      keepFilePreview(routeKey, loadedPreview)
    }
  }, [isArtifact, loadedPreview, routeKey])

  const retry = useMobileFilePreviewRetry(previewParams?.hostId, preview, connState, loadPreview)

  const displayPath =
    previewParams?.source === 'terminalArtifact'
      ? (previewParams.absolutePath ?? '')
      : (previewParams?.relativePath ?? '')
  const title = previewParams?.name ?? displayNameFromPreviewPath(displayPath)
  const worktreeId = previewSource?.source === 'worktree' ? previewSource.worktreeId : undefined
  const share = useMobileFilePreviewShare(previewSourceKey, worktreeId, title, displayPath)
  const worktreeLabel = getWorktreeLabel(
    previewParams?.worktreeName,
    previewParams?.worktreeId ?? '',
    t
  )
  const [previewMode, setPreviewMode] = usePreviewSourceMode(displayPath, lineColumn?.line)
  const startEditing = () => {
    keepPlace()
    setEditRequested(true)
    // HTML and SVG keep their switch while editing; Markdown's editor stands in for both sides.
    if (!isMarkdownPreview) {
      setPreviewMode('source')
    }
  }
  const insets = useSafeAreaInsets()
  const { message: toast, showToast } = useTransientToast()
  const canSave = editing && draftLoaded && draftContent !== savedContent
  const hasUnsavedDraft = hasUnsavedMobileFilePreviewDraft({
    draftSourceKey: draftSourceKeyRef.current,
    previewSourceKey,
    draftContent,
    savedContent
  })

  // Unmount retires pending saves; a refused back keeps the document and its save alive.
  const leave = useCallback(() => router.back(), [router])
  const editDraftKey = filePreviewEditDraftKey(previewSource, previewParams?.hostId, executionHost)
  const dropEditDraft = () => editDraftKey && dropDocumentEditDraft(editDraftKey)
  const { confirmingDiscard, requestBack, stay, discard } = useMobileFilePreviewBack({
    hasUnsavedDraft,
    leave,
    onDiscard: dropEditDraft
  })
  // Reload, once confirmed, drops the draft for what disk holds now.
  const reloadFromDisk = () => {
    revertDraft()
    dropEditDraft()
    void loadPreview()
  }

  return (
    <View style={styles.container}>
      <MobileFilePreviewHeader
        title={title}
        subtitle={previewParams ? worktreeLabel : undefined}
        params={previewParams}
        client={client}
        source={previewSource}
        displayPath={displayPath}
        preview={preview}
        share={share}
        editing={editing}
        canEdit={canEdit}
        isArtifact={isArtifact}
        canSave={canSave}
        saving={saving}
        hasConflict={conflict !== null}
        draftContent={draftContent}
        hasUnsavedDraft={hasUnsavedDraft}
        previewMode={previewMode}
        onPreviewModeChange={(mode) => {
          keepPlace()
          setPreviewMode(mode)
        }}
        onBack={requestBack}
        onEdit={startEditing}
        onSave={() => void save('save')}
        showToast={showToast}
      />
      <RouteOfflineBanner
        hasData={preview.status === 'ready' || preview.status === 'empty'}
        // Media is ready before its bytes are read.
        asOf={'kind' in preview && preview.kind === 'media' ? null : readAt}
        resizesOnce
      />
      <MobileFilePreviewPlaceContext value={handover}>
        <LoadedContent key={preview.status === 'loading' ? 'waiting' : 'loaded'} fill>
          <MobileFilePreviewBody
            preview={preview}
            client={client}
            connected={connState === 'connected'}
            worktreeId={worktreeId}
            relativePath={displayPath}
            title={title || t('files.filePreviewScreen.fileTitle', 'File')}
            editable={editing}
            autoFocus={editRequested}
            previewMode={previewMode}
            draftContent={draftContent}
            saveError={saveError}
            lineColumn={lineColumn}
            onDraftChange={setDraftContent}
            onImageError={() =>
              setPreview({
                status: 'error',
                message: t('files.filePreviewScreen.loadFailed', 'Unable to load preview'),
                reconnect: false
              })
            }
            onRetry={retry}
            unavailableAction={
              share && !share.busy && !share.failure
                ? {
                    label: t('files.fileExplorerRowActions.share', 'Share'),
                    onPress: share.onPress
                  }
                : null
            }
            onTerminalArtifactSourceRefreshed={(source) => {
              previewSourceRef.current = source
              setPreviewSource(source)
            }}
            linkParams={previewParams}
            onOpenFileFailed={showToast}
          />
        </LoadedContent>
      </MobileFilePreviewPlaceContext>
      <MobileFilePreviewEditDraft
        draftKey={editDraftKey}
        base={draftLoaded ? savedContent : null}
        editable={canEdit}
        live={draftContent}
        onRestore={(content) => {
          setDraftContent(content)
          startEditing()
        }}
        fallback={
          conflict && editing ? (
            <MobileFilePreviewConflictBar
              hostId={previewParams?.hostId ?? ''}
              conflict={conflict}
              saving={saving}
              onReload={reloadFromDisk}
              onOverwrite={() => void save('overwrite')}
            />
          ) : null
        }
      />
      <TransientToast message={toast} bottomInset={insets.bottom} />
      <MobileFilePreviewDiscardModal
        visible={confirmingDiscard}
        saving={saving}
        onConfirm={discard}
        onCancel={stay}
      />
    </View>
  )
}
