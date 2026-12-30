import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import { formatNativeChatFileReference } from '../../../../src/shared/native-chat/input/composer/agent-image-paste'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { saveMobileClipboardImageAsTempFile } from '../../files/attachments/mobile-clipboard-image'
import { uploadMobileTerminalFile } from '../../files/attachments/mobile-terminal-file-upload'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import {
  MobileFileTooLargeError,
  ImageLibraryPermissionError,
  type MobileImageSource
} from '../../platform/media-picking/media-picker-contract'
import { mobileNativeChatAttachActions } from '../../session/native-chat/composer/attachments/mobile-native-chat-attach-actions'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { launcherBotClient, type LauncherBot } from './use-launcher-bots'
import type { useLauncherDraft } from './use-launcher-draft'

const filesSchema = z.array(
  z.object({ name: z.string(), path: z.string().min(1), target: z.string() })
)

function readFiles(saved: string) {
  try {
    return saved ? filesSchema.parse(JSON.parse(saved)) : []
  } catch {
    return []
  }
}

// Launch has no chat session yet. Use the terminal's host upload and send its file references.
export function useLauncherAttachments(args: {
  draft: Omit<ReturnType<typeof useLauncherDraft>, 'sendDraft'>
  client: RpcClient | null
  desktopClient: RpcClient | null
  executionHostId: ExecutionHostId
  connectionId: string | null
  bot: LauncherBot | null
  /** The destination computer isn't known yet, so nothing can be sent to it. */
  awaitingTarget: boolean
  setError: (error: string) => void
}) {
  const t = useMobileTranslation()
  const picker = useMediaPicker()
  const { awaitingTarget, bot, desktopClient, draft, setError } = args
  const { attachments, setAttachments } = draft
  const files = useMemo(() => readFiles(attachments), [attachments])
  const connectionId = bot ? null : args.connectionId
  const target = JSON.stringify([
    bot?.executionHost ?? args.executionHostId,
    connectionId,
    bot?.expectedPeerFingerprint
  ])
  const wrongHost = !awaitingTarget && files.some((file) => file.target !== target)
  const [pending, setPending] = useState('')
  const picking = useRef(false)

  useLayoutEffect(
    () => () => {
      picking.current = false
    },
    []
  )

  async function attach(source: MobileImageSource) {
    if (picking.current || awaitingTarget || wrongHost) {
      return
    }
    const client = bot ? desktopClient && launcherBotClient(desktopClient, bot) : args.client
    if (!client) {
      setError(t('session.useImageAttachment.disconnected', 'Attach failed (disconnected)'))
      return
    }
    picking.current = true
    setError('')
    setPending(t('common.loading', 'Loading…'))
    let imageNumber = files.length + 1
    try {
      const picked = source === 'files' ? picker.pickFiles() : picker.pickImages('library')
      for await (const file of picked) {
        if (!picking.current) {
          return
        }
        const fileName = 'name' in file ? file.name : file.fileName
        const name =
          fileName ??
          t('chat.composerAttachments.imageNumber', 'Image #{{number}}', { number: imageNumber++ })
        setPending(t('chat.composerAttachments.uploadingFile', 'Uploading {{name}}', { name }))
        let path: string | null
        if ('chunks' in file) {
          try {
            path = await uploadMobileTerminalFile(client, file, {
              connectionId,
              shouldCancel: () => !picking.current
            })
          } finally {
            file.dispose?.()
          }
        } else {
          path = await saveMobileClipboardImageAsTempFile(client, file.base64, {
            connectionId,
            fileName
          })
        }
        if (!picking.current) {
          return
        }
        if (!path) {
          throw new Error('Empty upload path')
        }
        setAttachments((current) => JSON.stringify([...readFiles(current), { target, name, path }]))
      }
    } catch (error) {
      setError(
        error instanceof MobileFileTooLargeError
          ? t(
              'files.fileExplorerUpload.tooLarge',
              "Files over {{max}} MB can't be uploaded from the phone yet.",
              { max: error.limitMb }
            )
          : error instanceof ImageLibraryPermissionError
            ? t('session.useImageAttachment.permissionDenied', 'Photo permission denied')
            : t('session.useImageAttachment.attachFailed', 'Attach failed')
      )
    } finally {
      picking.current = false
      setPending('')
    }
  }

  const tags = files.map(({ name, path }) => ({
    key: path,
    label: name,
    onRemove: () =>
      setAttachments((current) => {
        const kept = readFiles(current).filter((file) => file.path !== path)
        return kept.length ? JSON.stringify(kept) : ''
      })
  }))
  return {
    pending,
    wrongHost,
    tags: pending ? [...tags, { key: 'upload', label: pending }] : tags,
    actions: mobileNativeChatAttachActions({
      t,
      onPhotos: awaitingTarget || wrongHost ? undefined : () => void attach('library'),
      onFiles: awaitingTarget || wrongHost ? undefined : () => void attach('files')
    }),
    prompt: [draft.prompt.trim(), ...files.map(({ path }) => formatNativeChatFileReference(path))]
      .filter(Boolean)
      .join('\n')
  }
}
