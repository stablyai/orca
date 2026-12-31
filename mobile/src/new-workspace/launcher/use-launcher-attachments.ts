import { ClipboardPaste } from 'lucide-react-native'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../src/shared/agent-session/agent-session-attachments'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { saveMobileClipboardImageAsTempFile } from '../../files/attachments/mobile-clipboard-image'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardReader } from '../../platform/clipboard/clipboard'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import {
  MobileFileTooLargeError,
  MOBILE_PICKED_FILE_MAX_BYTES,
  ImageLibraryPermissionError,
  type MobileImageSource
} from '../../platform/media-picking/media-picker-contract'
import { mobileNativeChatAttachActions } from '../../session/native-chat/composer/attachments/mobile-native-chat-attach-actions'
import {
  readMobilePastedImages,
  type MobilePastedImages
} from '../../session/native-chat/composer/attachments/mobile-native-chat-composer-paste'
import {
  NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS,
  saveMobileChatImage
} from '../../session/native-chat/composer/attachments/mobile-native-chat-image-attachment'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { waitForRpcClientReconnected } from '../../transport/rpc/rpc-client-reconnect-wait'
import { worktreeCreateCapabilityRead } from '../creation/mobile-workspace-create-operations'
import {
  launcherMessage,
  readLauncherFiles,
  sendableLauncherPhotoBytes
} from './launcher-bot-photos'
import { launcherBotClient, type LauncherBot } from './use-launcher-bots'
import type { LauncherTag } from './LauncherBox'
import type { useLauncherDraft } from './use-launcher-draft'

const IMAGE_FILE = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|tiff?|hei[cf]|svg)$/i

/** Asks the bot's own computer; a failed read keeps the file reference. */
async function storesPhonePhotos(client: RpcClient): Promise<boolean> {
  const reply = await worktreeCreateCapabilityRead.request(client).catch(() => null)
  const status = reply && worktreeCreateCapabilityRead.interpret(reply)
  const has = (capability: string) =>
    status?.accepted === true && status.value.capabilities?.includes(capability) === true
  return (
    has(AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY) &&
    has(AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY)
  )
}

// Launch has no chat session yet. Use the terminal's host upload and send its file references;
// a bot's Home chat already takes photos, which its new chat can then send as images.
export function useLauncherAttachments(args: {
  draft: Omit<ReturnType<typeof useLauncherDraft>, 'sendDraft'>
  client: RpcClient | null
  desktopClient: RpcClient | null
  executionHostId: ExecutionHostId
  connectionId: string | null
  bot: LauncherBot | null
  /** The picked bot's key, known before its computer lists it. */
  recipient: string | null
  /** The destination computer isn't known yet, so nothing can be sent to it. */
  awaitingTarget: boolean
  setError: (error: string) => void
}) {
  const t = useMobileTranslation()
  const picker = useMediaPicker()
  const clipboard = useClipboardReader()
  const { awaitingTarget, bot, desktopClient, draft, setError } = args
  const { attachments, setAttachments } = draft
  const files = useMemo(() => readLauncherFiles(attachments), [attachments])
  const connectionId = bot ? null : args.connectionId
  const target = JSON.stringify([
    bot?.executionHost ?? args.executionHostId,
    connectionId,
    bot?.expectedPeerFingerprint
  ])
  const wrongHost = !awaitingTarget && files.some((file) => file.target !== target)
  const { otherBotPhotos, overLimit, ...message } = launcherMessage(
    files,
    draft.prompt,
    target,
    args.recipient
  )
  const [pending, setPending] = useState('')
  const picking = useRef(false)

  useLayoutEffect(
    () => () => {
      picking.current = false
    },
    []
  )

  async function pickAttachments(source: MobileImageSource | MobilePastedImages) {
    if (source === 'files') {
      return picker.pickFiles()
    }
    if (source === 'library') {
      return picker.pickImages('library')
    }
    if (source.file && source.file.size > MOBILE_PICKED_FILE_MAX_BYTES) {
      throw new MobileFileTooLargeError(source.file.name)
    }
    const images = await readMobilePastedImages(source, clipboard)
    if (!images.length && picking.current) {
      setError(t('newWorkspace.launcher.noClipboardImage', 'No image on the clipboard'))
    }
    return images
  }

  async function attach(source: MobileImageSource | MobilePastedImages) {
    if (picking.current || awaitingTarget || wrongHost || otherBotPhotos) {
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
    const held = [...files]
    const home = source === 'files' ? null : bot?.bot.chatSessionId
    let stores: Promise<boolean> | undefined
    try {
      const picked = await pickAttachments(source)
      for await (const file of picked) {
        if (!picking.current) {
          return
        }
        const fileName = 'name' in file ? file.name : file.fileName
        const name =
          fileName ??
          t('chat.composerAttachments.imageNumber', 'Image #{{number}}', { number: imageNumber++ })
        setPending(t('chat.composerAttachments.uploadingFile', 'Uploading {{name}}', { name }))
        const bytes = home ? sendableLauncherPhotoBytes(file.base64, held) : null
        const photo =
          bot && bytes !== null && (await (stores ??= storesPhonePhotos(client)))
            ? { bot: bot.key, bytes }
            : undefined
        // Chosen before uploading: a store upload that fails may have landed, so it never falls back.
        const path = photo
          ? await saveMobileChatImage(client, file.base64, {
              attachmentSessionId: home,
              connectionId,
              waitForReconnect: async () =>
                (await waitForRpcClientReconnected(
                  client,
                  NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS
                )) && picking.current
            })
          : await saveMobileClipboardImageAsTempFile(client, file.base64, {
              connectionId,
              fileName
            })
        if (!picking.current) {
          return
        }
        if (!path) {
          throw new Error('Empty upload path')
        }
        const added = { target, name, path, photo }
        held.push(added)
        setAttachments((current) => JSON.stringify([...readLauncherFiles(current), added]))
      }
    } catch (error) {
      setError(
        error instanceof MobileFileTooLargeError
          ? t(
              'files.fileExplorerUpload.tooLarge',
              "Files over {{max}} MB can't be uploaded from the phone yet.",
              { max: Math.floor(MOBILE_PICKED_FILE_MAX_BYTES / (1024 * 1024)) }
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

  const tags = files.map(({ name, path, photo }): LauncherTag => ({
    key: path,
    kind: photo || IMAGE_FILE.test(path) ? 'image' : 'file',
    label: name,
    onRemove: () =>
      setAttachments((current) => {
        const kept = readLauncherFiles(current).filter((file) => file.path !== path)
        return kept.length ? JSON.stringify(kept) : ''
      })
  }))
  const canPick = !awaitingTarget && !wrongHost && !otherBotPhotos
  const actions = mobileNativeChatAttachActions({
    t,
    onPhotos: canPick ? () => void attach('library') : undefined,
    onFiles: canPick ? () => void attach('files') : undefined
  })
  // iOS can omit Paste entirely when the clipboard holds only a screenshot.
  if (canPick) {
    actions.push({
      id: 'paste-image',
      label: t('newWorkspace.launcher.pasteImage', 'Paste image'),
      icon: ClipboardPaste,
      closeBeforePress: true,
      onPress: () => void attach({ file: null })
    })
  }
  return {
    ...message,
    pending,
    wrongHost,
    /** Why these photos can't be sent; empty when they can. */
    refusal: otherBotPhotos
      ? `${t('session.failure.attachmentInvalid', "An attachment on this message can't be sent to the agent.")} ${t('session.writeNotice.reattachFile', 'Remove it and attach it again.')}`
      : overLimit === 'count'
        ? t(
            'chat.useImageUpload.imageCountLimit',
            'Up to {{max}} images per message. Remove other images or split the screenshot.',
            { max: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
          )
        : overLimit
          ? t('chat.useImageUpload.imageTooLarge', 'Image too large to attach')
          : '',
    tags: pending ? [...tags, { key: 'upload', kind: 'upload' as const, label: pending }] : tags,
    actions,
    onPasteImages:
      canPick && !pending ? (paste: MobilePastedImages) => void attach(paste) : undefined
  }
}
