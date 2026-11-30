import { agentImagePasteWrites } from '../../../../src/shared/native-chat/input/composer/agent-image-paste'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import {
  buildMobileTerminalImagePastePayload,
  saveMobileClipboardImageAsTempFile
} from './mobile-clipboard-image'
import {
  MobileUploadCancelledError,
  type MobileGalleryPick,
  MobileImageSource,
  PickedMobileFile,
  PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import { uploadMobileTerminalFile } from './mobile-terminal-file-upload'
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
  // True once the user stops the transfer; checked between chunks and before each paste.
  readonly shouldCancel?: () => boolean
  // False once the tab, terminal or scope that started the attach is gone; nothing more is sent.
  readonly isCurrent?: () => boolean
}

export class PartialMobileImageAttachmentError extends Error {
  readonly attachedCount: number
  override readonly cause: unknown

  constructor(attachedCount: number, cause: unknown) {
    super(errorMessage(cause))
    this.name = 'PartialMobileImageAttachmentError'
    this.attachedCount = attachedCount
    this.cause = cause
  }
}

export async function attachMobileImageToTerminal(
  source: MobileImageSource,
  deps: AttachMobileImageDeps
): Promise<boolean> {
  const {
    client,
    terminal,
    getConnectionId,
    pickImages,
    onUploadStart,
    fitImage,
    beforeTerminalSend,
    shouldCancel,
    isCurrent = () => true
  } = deps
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
      if (shouldCancel?.()) {
        throw new MobileUploadCancelledError()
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
    if (error instanceof MobileUploadCancelledError) {
      throw error
    }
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
  // The lease wait can outlast a cancel tap or a tab switch.
  if (shouldCancel?.()) {
    throw new MobileUploadCancelledError()
  }
  if (!isCurrent()) {
    return false
  }
  const pastedCount = await writeTerminalPaste(imagePaths, deps)
  if (pastedCount === false) {
    return false
  }
  if (uploadFailure) {
    throw new PartialMobileImageAttachmentError(pastedCount, uploadFailure.error)
  }
  return true
}

type TerminalPasteDeps = Omit<AttachMobileImageDeps, 'pickImages'>

// Picks may hold many files; each is uploaded and pasted in order, stopping at the first failure.
export async function attachMobileFilesToTerminal(
  deps: TerminalPasteDeps & {
    readonly pickFiles: () => AsyncIterable<PickedMobileFile>
  }
): Promise<boolean> {
  let sentAny = false
  for await (const file of deps.pickFiles()) {
    if (!(await pasteMobileFileIntoTerminal(file, deps))) {
      return sentAny
    }
    sentAny = true
  }
  return sentAny
}

// One gallery pick: photos paste as images, videos as streamed files; cache copies of unsent videos go when it ends.
export async function attachMobileGalleryToTerminal(
  deps: TerminalPasteDeps & { readonly pickGallery: () => Promise<MobileGalleryPick> }
): Promise<boolean> {
  const { images, videos } = await deps.pickGallery()
  let sentAny = false
  try {
    if (images.length > 0) {
      if (!(await attachMobileImageToTerminal('library', { ...deps, pickImages: () => images }))) {
        return sentAny
      }
      sentAny = true
    }
    for (const video of videos) {
      if (!(await pasteMobileFileIntoTerminal(video, deps))) {
        return sentAny
      }
      sentAny = true
    }
    return sentAny
  } finally {
    videos.forEach((video) => video.dispose?.())
  }
}

async function pasteMobileFileIntoTerminal(
  file: PickedMobileFile,
  deps: TerminalPasteDeps
): Promise<boolean> {
  deps.onUploadStart?.()
  const connectionId = await deps.getConnectionId()
  if (deps.isCurrent?.() === false) {
    file.dispose?.()
    return false
  }
  const path = await uploadMobileTerminalFile(deps.client, file, {
    connectionId,
    shouldCancel: deps.shouldCancel
  }).finally(() => file.dispose?.())
  return pastePathIntoTerminal(path, deps)
}

async function pastePathIntoTerminal(path: string, deps: TerminalPasteDeps): Promise<boolean> {
  const { terminal, beforeTerminalSend, shouldCancel, isCurrent = () => true } = deps
  if (shouldCancel?.()) {
    throw new MobileUploadCancelledError()
  }
  if (!isCurrent() || (beforeTerminalSend && !(await beforeTerminalSend(terminal)))) {
    return false
  }
  // The lease wait can outlast a cancel tap or a tab switch.
  if (shouldCancel?.()) {
    throw new MobileUploadCancelledError()
  }
  if (!isCurrent()) {
    return false
  }
  return (await writeTerminalPaste([path], deps)) !== false
}

// Brackets each path atomically and separates following typing with a space so it cannot glue onto a filename.
// Returns how many writes landed, or false once the scope that started the attach is gone.
async function writeTerminalPaste(
  paths: readonly string[],
  { client, agent, terminal, deviceToken, isCurrent = () => true }: TerminalPasteDeps
): Promise<number | false> {
  const normalizedAgent = agent?.trim()
  const writes = agentImagePasteWrites(
    normalizedAgent,
    paths.map((path) => buildMobileTerminalImagePastePayload(path, normalizedAgent)),
    true
  )
  let pastedCount = 0
  for (const text of writes) {
    if (!isCurrent()) {
      return false
    }
    try {
      const response = await nativeChatTerminalWrite.request(client, {
        terminal,
        text,
        enter: false,
        ...(deviceToken ? { client: { id: deviceToken, type: 'mobile' as const } } : {})
      })
      if (nativeChatTerminalWrite.interpret(response) !== true) {
        throw new Error('Terminal input was not accepted')
      }
      pastedCount += 1
    } catch (error) {
      if (pastedCount > 0) {
        throw new PartialMobileImageAttachmentError(pastedCount, error)
      }
      throw error
    }
  }
  return pastedCount
}
