import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import { formatNativeChatFileReference } from '../../../../src/shared/native-chat/input/composer/agent-image-paste'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard/clipboard-image'
import { saveMobileClipboardImageAsTempFile } from '../../files/attachments/mobile-clipboard-image'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import {
  MobileFileTooLargeError,
  ImageLibraryPermissionError,
  type MobileImageSource,
  type PickedMobileFile,
  type PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import { encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { mobileNativeChatAttachActions } from '../../session/native-chat/composer/attachments/mobile-native-chat-attach-actions'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { launcherBotClient, type LauncherBot } from './use-launcher-bots'
import type { useLauncherDraft } from './use-launcher-draft'

const filesSchema = z.array(
  z.object({ name: z.string(), path: z.string().min(1), target: z.string() })
)

// The host's temp-file save takes one base64 payload, so a picked file is held whole up to its limit.
async function pickedBase64(file: PickedMobileFile | PickedMobileImage): Promise<string> {
  if ('base64' in file) {
    return file.base64
  }
  if (file.byteLength > CLIPBOARD_IMAGE_MAX_SOURCE_BYTES) {
    throw new MobileFileTooLargeError(file.name, CLIPBOARD_IMAGE_MAX_SOURCE_BYTES)
  }
  const whole = new Uint8Array(file.byteLength)
  let offset = 0
  for await (const chunk of file.readBytes()) {
    if (offset + chunk.byteLength > whole.byteLength) {
      throw new MobileFileTooLargeError(file.name, CLIPBOARD_IMAGE_MAX_SOURCE_BYTES)
    }
    whole.set(chunk, offset)
    offset += chunk.byteLength
  }
  return encodeBase64Bytes(whole.subarray(0, offset))
}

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
        const path = await saveMobileClipboardImageAsTempFile(client, await pickedBase64(file), {
          connectionId,
          fileName
        })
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
        error instanceof MobileFileTooLargeError && error.maxBytes !== null
          ? t(
              'files.fileExplorerUpload.tooLarge',
              "Files over {{max}} MB can't be uploaded from the phone yet.",
              { max: Math.floor(error.maxBytes / (1024 * 1024)) }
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
