import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  createRejectedNativeFileDropPayload,
  NATIVE_FILE_DROP_MAX_PATHS,
  type NativeFileDropRejectedPayload
} from '#shared/file-import/native-file-drop'
import {
  OS_FILE_DROP_OWNER_ATTRIBUTE,
  type DroppedPathConsumer,
  type PreparedDroppedPaths
} from '#shared/file-import/native-file-drop-preparation'
import { prepareOsFileDropPaths } from './os-file-drop-preparation'
import { hasOsFileDragTypes } from './os-file-drop-cancellation-guard'
import {
  filesFromBrowserDrop,
  holdBrowserAttachmentFiles,
  releaseBrowserAttachmentFiles
} from './browser-attachment-files'
import { holdBrowserDrop } from './browser-folder-drop'

export type OsFileDropSequence = { deliveryTail: Promise<void> }

/** Create once per destination and share across its sibling roots. */
export function createOsFileDropSequence(): OsFileDropSequence {
  return { deliveryTail: Promise.resolve() }
}

/** Runs `task` after every delivery already queued on `sequence`. */
export function enqueueOsFileDropTask(
  sequence: OsFileDropSequence,
  task: () => Promise<void>
): Promise<void> {
  sequence.deliveryTail = sequence.deliveryTail.then(task)
  return sequence.deliveryTail
}

type OsFileDropContext<Destination> = {
  target: EventTarget | null
  destination?: Destination
}

type OsFileDropOwnerOptions<Destination> = {
  canAccept?: boolean | ((event: DragEvent) => boolean)
  captureDestination?: (event: DragEvent) => Destination
} & (
  | {
      kind: 'files'
      onFiles: (files: File[], context: OsFileDropContext<Destination>) => void
    }
  | {
      kind?: 'paths'
      consumer:
        | DroppedPathConsumer
        | ((destination: Destination | undefined) => DroppedPathConsumer)
      sequence: OsFileDropSequence | ((destination: Destination | undefined) => OsFileDropSequence)
      /** Web destinations that upload bytes receive held-file tokens because browser drops have no local paths. */
      acceptsBrowserFiles?: boolean
      /** With acceptsBrowserFiles, walks dropped folders into held trees instead of treating them as files. */
      acceptsBrowserFolders?: boolean
      /** Replaces root liveness for paths; preparation failures still reach onDrop. */
      isDestinationLive?: (context: OsFileDropContext<Destination>) => boolean
      onDrop: (
        prepared: PreparedDroppedPaths,
        context: OsFileDropContext<Destination>
      ) => void | Promise<void>
    }
)

const registeredRoots = new WeakMap<HTMLElement, true>()

// Chromium answers a canceled dragenter with its own default, and a 'move' may make the source delete the file.
const EFFECTS_DEFAULTING_TO_COPY: ReadonlySet<string | undefined> = new Set([
  'all',
  'copy',
  'copyLink'
])

function isNearestOwner(root: HTMLElement, event: DragEvent): boolean {
  for (const entry of event.composedPath()) {
    if (entry instanceof HTMLElement && registeredRoots.has(entry)) {
      return entry === root
    }
  }
  return false
}

function rejectedDrop(
  reason: NativeFileDropRejectedPayload['reason'],
  pathCount: number,
  byteLength = 0
): PreparedDroppedPaths {
  return { paths: [], failures: [{ target: 'rejected', reason, pathCount, byteLength }] }
}

/** Attach the returned callback ref to the element that owns an OS file drop. */
export function useOsFileDropOwner<Destination = undefined>(
  ownerRef: RefObject<HTMLElement | null>,
  options: OsFileDropOwnerOptions<Destination>
): (root: HTMLElement | null) => void {
  const optionsRef = useRef(options)
  const detachRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    optionsRef.current = options
  }, [options])

  return useCallback(
    (root: HTMLElement | null) => {
      detachRef.current?.()
      detachRef.current = null
      ownerRef.current = root
      if (!root) {
        return
      }

      let attached = true
      const canAccept = (event: DragEvent): boolean => {
        const availability = optionsRef.current.canAccept
        return typeof availability === 'function' ? availability(event) : availability !== false
      }

      const onDragEnter = (event: DragEvent): void => {
        if (!hasOsFileDragTypes(event.dataTransfer?.types) || !isNearestOwner(root, event)) {
          return
        }
        // An uncanceled enter refuses; a canceled 'none' would become the default 'copy'.
        if (
          !EFFECTS_DEFAULTING_TO_COPY.has(event.dataTransfer?.effectAllowed) ||
          !canAccept(event)
        ) {
          return
        }
        // Not stopped: the sidebar and explorer count enters for their highlight.
        event.preventDefault()
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = 'copy'
        }
      }

      const onDragOver = (event: DragEvent): void => {
        if (!hasOsFileDragTypes(event.dataTransfer?.types) || !isNearestOwner(root, event)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = canAccept(event) ? 'copy' : 'none'
        }
      }

      const onDrop = (event: DragEvent): void => {
        if (!hasOsFileDragTypes(event.dataTransfer?.types) || !isNearestOwner(root, event)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (!event.isTrusted) {
          return
        }
        if (!canAccept(event)) {
          return
        }

        const currentOptions = optionsRef.current
        const context: OsFileDropContext<Destination> = { target: event.target }
        if (currentOptions.captureDestination) {
          context.destination = currentOptions.captureDestination(event)
        }
        const files = Array.from(event.dataTransfer?.files ?? [])
        if (currentOptions.kind === 'files') {
          currentOptions.onFiles(files, context)
          return
        }
        const { consumer, onDrop: deliver, isDestinationLive } = currentOptions
        const sequence =
          typeof currentOptions.sequence === 'function'
            ? currentOptions.sequence(context.destination)
            : currentOptions.sequence
        const preparationConsumer =
          typeof consumer === 'function' ? consumer(context.destination) : consumer
        const queueDelivery = (
          prepared: PreparedDroppedPaths | Promise<PreparedDroppedPaths>
        ): void => {
          sequence.deliveryTail = sequence.deliveryTail
            .then(async () => {
              const result = await prepared
              const live = isDestinationLive ? isDestinationLive(context) : attached
              if (isDestinationLive || attached) {
                await deliver(live ? result : { ...result, paths: [] }, context)
              }
              if (!live) {
                // Never silent in the log: a drop no destination takes is otherwise invisible.
                if (result.paths.length > 0) {
                  console.warn('[drop] dropped files discarded: their destination closed', {
                    count: result.paths.length
                  })
                }
                // A drop no destination takes must not leave its browser files held.
                releaseBrowserAttachmentFiles(result.paths)
              }
            })
            .catch((error: unknown) => console.error('OS file drop owner callback failed', error))
        }
        if (files.length > NATIVE_FILE_DROP_MAX_PATHS) {
          queueDelivery({
            paths: [],
            failures: [
              createRejectedNativeFileDropPayload({
                status: 'rejected',
                reason: 'too-many-paths',
                pathCount: files.length,
                byteLength: 0
              })
            ]
          })
          return
        }

        const fs = window.api?.fs
        // The web fallback proxy fabricates methods absent from the concrete namespace.
        const getPathForFile = fs && 'getPathForFile' in fs ? fs.getPathForFile : undefined
        if (!getPathForFile) {
          if (currentOptions.acceptsBrowserFiles && currentOptions.acceptsBrowserFolders) {
            queueDelivery(holdBrowserDrop(event.dataTransfer))
            return
          }
          queueDelivery(
            currentOptions.acceptsBrowserFiles
              ? {
                  paths: holdBrowserAttachmentFiles(filesFromBrowserDrop(event.dataTransfer)),
                  failures: []
                }
              : rejectedDrop('unresolved-paths', files.length)
          )
          return
        }

        const paths: string[] = []
        for (const file of files) {
          try {
            const path = getPathForFile(file)
            if (path) {
              paths.push(path)
            }
          } catch {
            // A virtual file may not have a local path.
          }
        }
        if (paths.length === 0) {
          queueDelivery(rejectedDrop('unresolved-paths', files.length))
          return
        }

        const unresolvedCount = files.length - paths.length
        const resolutionFailures = unresolvedCount
          ? rejectedDrop('unresolved-paths', unresolvedCount).failures
          : []
        const preparation = prepareOsFileDropPaths(paths, preparationConsumer).then((prepared) => ({
          paths: prepared.paths,
          failures: [...resolutionFailures, ...prepared.failures],
          ...(prepared.storedChatImagePaths?.length
            ? { storedChatImagePaths: prepared.storedChatImagePaths }
            : {})
        }))
        queueDelivery(preparation)
      }

      root.setAttribute(OS_FILE_DROP_OWNER_ATTRIBUTE, '')
      registeredRoots.set(root, true)
      root.addEventListener('dragenter', onDragEnter, true)
      root.addEventListener('dragover', onDragOver, true)
      root.addEventListener('drop', onDrop, true)
      detachRef.current = () => {
        attached = false
        root.removeEventListener('dragenter', onDragEnter, true)
        root.removeEventListener('dragover', onDragOver, true)
        root.removeEventListener('drop', onDrop, true)
        registeredRoots.delete(root)
        root.removeAttribute(OS_FILE_DROP_OWNER_ATTRIBUTE)
      }
    },
    [ownerRef]
  )
}
