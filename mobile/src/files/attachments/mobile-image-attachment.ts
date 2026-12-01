import { separateImagePasteFromFollowingText } from '../../../../src/shared/terminal/input/image-paste-following-text'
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

export type AttachMobileImageDeps = {
  readonly agent?: string | null
  readonly client: MobileClipboardImageRpcSender
  readonly terminal: string
  readonly deviceToken: string | null
  readonly getConnectionId: () => Promise<string | null>
  // Injected so this module stays free of expo/react-native imports (and unit-testable).
  readonly pickImage: (source: MobileImageSource) => Promise<PickedMobileImage | null>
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
    pickImage,
    onUploadStart,
    fitImage,
    beforeTerminalSend,
    isCurrent = () => true
  }: AttachMobileImageDeps
): Promise<boolean> {
  const pickedImage = await pickImage(source)
  if (!pickedImage || !isCurrent()) {
    return false
  }
  onUploadStart?.()
  const picked = fitImage ? await fitImage(pickedImage) : pickedImage
  const connectionId = await getConnectionId()
  if (!isCurrent()) {
    return false
  }
  const imagePath = await saveMobileClipboardImageAsTempFile(client, picked.base64, {
    connectionId,
    fileName: picked.fileName
  })
  // Always bracket injected image paths atomically and append a space so following typing cannot glue onto the filename.
  const payload = separateImagePasteFromFollowingText(
    buildMobileTerminalImagePastePayload(imagePath, agent),
    true
  )
  if (
    !isCurrent() ||
    (beforeTerminalSend && !(await beforeTerminalSend(terminal))) ||
    !isCurrent()
  ) {
    return false
  }
  const response = await nativeChatTerminalWrite.request(client, {
    terminal,
    text: payload,
    enter: false,
    ...(deviceToken ? { client: { id: deviceToken, type: 'mobile' as const } } : {})
  })
  if (nativeChatTerminalWrite.interpret(response) !== true) {
    throw new Error('Terminal input was not accepted')
  }
  return true
}
