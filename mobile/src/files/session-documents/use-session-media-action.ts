import { useLayoutEffect, useRef, useState } from 'react'
import { Download, Share } from 'lucide-react-native'
import { CLIPBOARD_IMAGE_MAX_BASE64_CHARS } from '#shared/clipboard/clipboard-image'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { isSafeBridgeRelativePath } from '../../mobile-web-shell/bridge/native-capabilities/bridge-video-save-verb'
import { useImageActions } from '../../platform/image-actions/image-actions'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { imageViewerAction } from '../../session/native-chat/visual/MobileImageViewerActions'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { displayNameFromPreviewPath } from '../preview/mobile-file-preview-route'
import {
  useMobileFilePreviewShare,
  type MobileFilePreviewShare
} from '../preview/use-mobile-file-preview-share'

type Controller = Pick<
  MobileSessionGroups,
  'documents' | 'route' | 'feedback' | 'connection' | 'bulkClose'
>

function sessionMedia(controller: Controller, tab: MobileSessionTab | null) {
  if (tab?.type !== 'file' || tab.diffSource || tab.mode === 'diff') {
    return null
  }
  const doc = controller.documents.fileDocs.get(tab.id)
  if (doc?.status !== 'ready') {
    return null
  }
  if (doc.kind === 'image' && doc.sharePath && doc.dataUri.startsWith('data:image/')) {
    const length = doc.dataUri.length - doc.dataUri.indexOf(',') - 1
    return {
      path: doc.sharePath,
      image: length <= CLIPBOARD_IMAGE_MAX_BASE64_CHARS ? doc.dataUri : null
    }
  }
  if (doc.kind !== 'media') {
    return null
  }
  const { media } = doc
  if (media.source === 'terminalArtifact' || media.worktreeId !== controller.route.worktreeId) {
    return null
  }
  if (media.mimeType.startsWith('video/')) {
    return { path: media.relativePath, image: null }
  }
  const preview = controller.documents.previewImage
  if (media.mimeType.startsWith('image/')) {
    return { path: media.relativePath, image: preview?.media === media ? preview.image : null }
  }
  return null
}

export function useSessionMediaAction(
  controller: Controller,
  menuTab: MobileSessionTab | null,
  scopeKey: string
): { action: ActionSheetAction | null; share: MobileFilePreviewShare | null } {
  const t = useMobileTranslation()
  const actionsFor = useImageActions()
  const { showToast } = controller.feedback
  // Closing the menu must keep the original transfer alive through closeBeforePress and retry.
  const tab = menuTab ?? controller.bulkClose.activeFileTab
  const media = sessionMedia(controller, tab)
  const path = media && isSafeBridgeRelativePath(media.path) ? media.path : ''
  const scope = path ? JSON.stringify([scopeKey, tab?.id, path]) : null
  const name = path ? displayNameFromPreviewPath(path) : ''
  const interrupted = useRef<{ scopeKey: string; name: string } | null>(null)
  const share = useMobileFilePreviewShare(scope, controller.route.worktreeId, name, path, () => {
    interrupted.current = { scopeKey, name }
  })
  const current = useRef<{ scopeKey: string; scope: string | null } | null>(null)
  const saving = useRef(false)
  const [savingImage, setSavingImage] = useState(false)
  useLayoutEffect(() => {
    current.current = { scopeKey, scope }
    // The gallery copy may outlive cancellation. Only identify the file in its own workspace.
    const video = interrupted.current
    interrupted.current = null
    if (video?.scopeKey === scopeKey) {
      const message = t(
        'files.filePreviewShare.videoSaveUnconfirmed',
        'Couldn’t confirm the save. Check your gallery before saving again.'
      )
      showToast(`${message} · ${video.name}`)
    }
    return () => {
      current.current = null
    }
  }, [scopeKey, scope, showToast, t])

  if (!scope || !menuTab) {
    return { action: null, share }
  }
  const isCurrent = () => current.current?.scope === scope
  const act = media?.image && actionsFor?.(media.image)
  if (act) {
    // The phone can finish saving after a tab switch. Identify the original file in that case.
    const save = imageViewerAction(
      t,
      'save',
      act,
      (message) =>
        current.current?.scopeKey === scopeKey &&
        showToast(isCurrent() ? message : `${message} · ${name}`)
    )
    return {
      share,
      action: {
        ...save,
        disabled: savingImage || share?.busy,
        onPress: () => {
          if (!isCurrent() || saving.current || share?.busy) {
            return
          }
          saving.current = true
          setSavingImage(true)
          void save.onPress().finally(() => {
            saving.current = false
            setSavingImage(false)
          })
        }
      }
    }
  }
  if (!share) {
    return { action: null, share: null }
  }
  const saveVideo = share.saveVideo
  return {
    share,
    action: {
      id: saveVideo ? 'saveVideo' : 'share',
      label: saveVideo
        ? t('files.filePreviewActions.saveVideo', 'Save video')
        : t('files.fileExplorerRowActions.share', 'Share'),
      icon: saveVideo ? Download : Share,
      disabled: share.busy || controller.connection.presentedConnState !== 'connected',
      closeBeforePress: true,
      onPress: () => {
        if (!isCurrent()) {
          return
        }
        if (saveVideo) {
          saveVideo(() => showToast(t('files.filePreviewActions.videoSaved', 'Video saved')))
        } else {
          share.onPress()
        }
      }
    }
  }
}
