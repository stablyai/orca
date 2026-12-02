import { agentImagePasteWrites } from '../../../../src/shared/native-chat/input/composer/agent-image-paste'
import {
  buildMobileTerminalImagePastePayload,
  saveMobileClipboardImageAsTempFile
} from './mobile-clipboard-image'
import type {
  MobileImageSource,
  PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import { nativeChatTerminalWrite } from '../../terminal/session/mobile-session-terminal-operations'
import type { MobileClipboardImageRpcSender } from './mobile-clipboard-image-operations'

type PickedMobileImages =
  | Iterable<PickedMobileImage>
  | AsyncIterable<PickedMobileImage>
  | Promise<Iterable<PickedMobileImage> | AsyncIterable<PickedMobileImage>>

export type AttachMobileImageDeps = {
  readonly agent?: string | null
  readonly client: MobileClipboardImageRpcSender
  readonly terminal: string
  readonly deviceToken: string | null
  readonly getConnectionId: () => Promise<string | null>
  // Injected so this module stays free of expo/react-native imports (and unit-testable).
  readonly pickImages: (source: MobileImageSource) => PickedMobileImages
  // Start spinner only after selection; the OS picker may remain open a long time.
  readonly onUploadStart?: () => void
  readonly fitImage?: (image: PickedMobileImage) => Promise<PickedMobileImage>
  readonly beforeTerminalSend?: (terminal: string) => Promise<boolean>
  readonly isCurrent?: () => boolean
}

export async function attachMobileImageToTerminal(
  source: MobileImageSource,
  {
    client,
    agent,
    terminal,
    deviceToken,
    getConnectionId,
    pickImages,
    onUploadStart,
    fitImage,
    beforeTerminalSend,
    isCurrent = () => true
  }: AttachMobileImageDeps
): Promise<boolean> {
  const picked = await pickImages(source)
  if (!isCurrent()) {
    return false
  }
  const imagePaths: string[] = []
  let uploadFailure: { readonly error: unknown } | null = null
  let connectionId: string | null = null
  let uploadStarted = false
  try {
    for await (const pickedImage of picked) {
      if (!isCurrent()) {
        return false
      }
      if (!uploadStarted) {
        uploadStarted = true
        onUploadStart?.()
        connectionId = await getConnectionId()
        if (!isCurrent()) {
          return false
        }
      }
      const fitted = fitImage ? await fitImage(pickedImage) : pickedImage
      if (!isCurrent()) {
        return false
      }
      const imagePath = await saveMobileClipboardImageAsTempFile(client, fitted.base64, {
        connectionId,
        fileName: fitted.fileName
      })
      imagePaths.push(imagePath)
    }
  } catch (error) {
    // Completed uploads are already on the host; paste them first, then surface the failure.
    uploadFailure = { error }
  }
  if (!isCurrent()) {
    return false
  }
  if (imagePaths.length === 0) {
    if (uploadFailure) {
      throw uploadFailure.error
    }
    return false
  }
  if (beforeTerminalSend && !(await beforeTerminalSend(terminal))) {
    if (uploadFailure && isCurrent()) {
      throw uploadFailure.error
    }
    return false
  }
  if (!isCurrent()) {
    return false
  }
  // Always bracket injected image paths atomically and separate following typing with a space.
  const normalizedAgent = agent?.trim()
  const writes = agentImagePasteWrites(
    normalizedAgent,
    imagePaths.map((path) => buildMobileTerminalImagePastePayload(path, normalizedAgent)),
    true
  )
  for (const text of writes) {
    if (!isCurrent()) {
      return false
    }
    const response = await nativeChatTerminalWrite.request(client, {
      terminal,
      text,
      enter: false,
      ...(deviceToken ? { client: { id: deviceToken, type: 'mobile' as const } } : {})
    })
    if (nativeChatTerminalWrite.interpret(response) !== true) {
      throw new Error('Terminal input was not accepted')
    }
  }
  if (uploadFailure) {
    throw uploadFailure.error
  }
  return true
}
