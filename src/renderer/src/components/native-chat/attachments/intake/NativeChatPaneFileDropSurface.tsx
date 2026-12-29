import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '#shared/native-chat/input/composer/agent-inline-image-types'
import { NATIVE_FILE_DROP_MAX_PATHS } from '#shared/file-import/native-file-drop'
import { toast } from 'sonner'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  createOsFileDropSequence,
  type OsFileDropSequence,
  useOsFileDropOwner
} from '@/lib/files/drop/use-os-file-drop-owner'
import { getNativeFileDropRejectionMessage } from '@/lib/files/drop/native-file-drop-rejection-message'
import { nativeChatDockFitActive } from '../../pane/dock/native-chat-dock-fit'
import { captureImageDropMotion } from './native-chat-image-drop-motion'
import {
  NativeChatFileDropHintContext,
  NativeChatPaneFileDropOverlay,
  type NativeChatFileDropHint
} from './NativeChatFileDropHint'
import {
  makeNativeChatPaneFileDropHandlers,
  draggedImageCount,
  type NativeChatPaneDropClaim,
  type CapturedNativeChatDrop
} from './native-chat-pane-file-drop'

/** Read the mounted composer’s claim at event time so guard changes apply to the current drag. */
export type NativeChatPaneDropRegistration = {
  getClaim: () => NativeChatPaneDropClaim
  destinationKey: string
  focusScopeKey?: string
}

type RegisterPaneDropClaim = ((registration: NativeChatPaneDropRegistration) => () => void) & {
  clearHover?: () => void
}

const NativeChatPaneFileDropContext = createContext<RegisterPaneDropClaim | null>(null)

type Destination = {
  key: string
  drop: CapturedNativeChatDrop
  hint?: NativeChatFileDropHint
  onImageReserved?: (id: string) => void
}
const PreparingDrops = createContext<readonly Destination[]>([])

// The same pane can host multiple drafts. Order drops within each, even across a remount.
function createDraftDropSequences() {
  const queues = new Map<string, { last: Destination; sequence: OsFileDropSequence }>()
  const sequence = (destination?: Destination): OsFileDropSequence => {
    if (!destination) {
      return createOsFileDropSequence()
    }
    const { key } = destination
    const queue = queues.get(key)?.sequence ?? createOsFileDropSequence()
    queues.set(key, { last: destination, sequence: queue })
    return queue
  }
  const release = (destination: Destination): void => {
    if (queues.get(destination.key)?.last === destination) {
      queues.delete(destination.key)
    }
  }
  return { sequence, release }
}

/** Publish the composer’s claim so the whole pane accepts its file drops. */
export function useNativeChatPaneFileDropClaim(claim: NativeChatPaneDropClaim): boolean {
  const register = useContext(NativeChatPaneFileDropContext)
  const claimRef = useRef(claim)
  useLayoutEffect(() => {
    claimRef.current = claim
  })
  useLayoutEffect(() => {
    if (claim.disabled) {
      register?.clearHover?.()
    }
  }, [claim.disabled, register])
  const { destinationKey, focusScopeKey } = claim
  const registration = useMemo<NativeChatPaneDropRegistration>(
    () => ({ getClaim: () => claimRef.current, destinationKey, focusScopeKey }),
    [destinationKey, focusScopeKey]
  )
  // A guard transition ends the current hover before the next paint.
  useLayoutEffect(() => register?.(registration), [register, registration])
  return useContext(PreparingDrops).some(({ key }) => key === destinationKey)
}

/** A tight dock can still preview another square tile without growing or moving the text. */
function canPreviewImageDrop(pane: HTMLElement | null, scope?: string): boolean {
  const composer =
    scope && pane?.querySelector(`[data-native-chat-composer-scope="${CSS.escape(scope)}"]`)
  if (!composer || !nativeChatDockFitActive(composer)) {
    return true
  }
  const row = composer.querySelector('[data-native-chat-composer-attachments]')
  const last = row?.lastElementChild
  if (!row || !last) {
    return false
  }
  const bounds = row.getBoundingClientRect()
  const tile = last.getBoundingClientRect()
  const style = getComputedStyle(row)
  const room = style.direction === 'rtl' ? tile.left - bounds.left : bounds.right - tile.right
  return (
    room >=
    tile.height + Number.parseFloat(style.columnGap) + Number.parseFloat(style.paddingInlineEnd)
  )
}

function usePaneDropHover(ownerRef: React.RefObject<HTMLElement | null>) {
  const [hover, setHover] = useState<NativeChatFileDropHint | null>(null)
  const cursor = useRef<HTMLElement | undefined>(undefined)
  const clearHover = useCallback(() => {
    cursor.current?.remove()
    cursor.current = undefined
    setHover(null)
  }, [])
  const showHover = useLatestHandler((claim: NativeChatPaneDropClaim, event: DragEvent) => {
    const marker = claim.scopeEditor?.()?.positionFileDrop?.(event, cursor.current)
    if (marker !== cursor.current) {
      cursor.current?.remove()
      cursor.current = marker
    }
    const scope = claim.focusScopeKey
    const current = hover?.scope === scope ? hover : null
    // Keep the decision stable while the preview itself changes the dock height.
    let count = current?.count ?? 0
    if (!current && claim.imageSlot && canPreviewImageDrop(ownerRef.current, scope)) {
      count = draggedImageCount(event.dataTransfer?.items)
    }
    const kind = count ? 'image' : marker ? 'inline' : 'file'
    if (kind !== current?.kind) {
      setHover({ scope, kind, count })
    }
  })
  // End hover even when the gesture finishes outside this pane.
  const dragging = Boolean(hover)
  useLayoutEffect(() => {
    if (!dragging) {
      return
    }
    const droppedOutside = (event: DragEvent): void => {
      if (!(event.target instanceof Node) || !ownerRef.current?.contains(event.target)) {
        clearHover()
      }
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        clearHover()
      }
    }
    const resume = (event: PointerEvent): void => {
      if (!event.buttons) {
        clearHover()
      }
    }
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    document.addEventListener('drop', droppedOutside, options)
    document.addEventListener('dragend', clearHover, options)
    document.addEventListener('pointerdown', clearHover, options)
    document.addEventListener('pointermove', resume, options)
    document.addEventListener('keydown', escape, options)
    window.addEventListener('blur', clearHover, { signal: controller.signal })
    return () => {
      controller.abort()
      cursor.current?.remove()
    }
  }, [dragging, clearHover, ownerRef])

  return { hover, showHover, clearHover }
}

export function NativeChatPaneFileDropSurface({
  className,
  children
}: {
  className: string
  children: React.ReactNode
}): React.JSX.Element {
  const [registrations, setRegistrations] = useState<NativeChatPaneDropRegistration[]>([])
  const [activeScope, setActiveScope] = useState<string | null>(null)
  const registration =
    registrations.find((entry) => entry.focusScopeKey === activeScope) ??
    registrations.find((entry) => !entry.focusScopeKey?.startsWith('queued-edit:')) ??
    registrations[0] ??
    null
  const claimForTarget = useCallback(
    (target: EventTarget | null): NativeChatPaneDropClaim | null => {
      const scope =
        target instanceof Element
          ? target.closest<HTMLElement>('[data-native-chat-composer-scope]')?.dataset
              .nativeChatComposerScope
          : undefined
      return (
        (scope
          ? registrations.find((entry) => entry.focusScopeKey === scope)
          : registration
        )?.getClaim() ?? null
      )
    },
    [registration, registrations]
  )
  const [preparing, setPreparing] = useState<Destination[]>([])
  const ownerRef = useRef<HTMLElement | null>(null)
  const { hover, showHover, clearHover } = usePaneDropHover(ownerRef)
  const hints = useMemo(() => {
    const pending = preparing.flatMap(({ hint }) => hint ?? [])
    return hover ? [hover, ...pending] : pending
  }, [hover, preparing])
  const [{ sequence, release }] = useState(createDraftDropSequences)
  const attachOwner = useOsFileDropOwner<Destination | undefined>(ownerRef, {
    consumer: (destination) => destination?.drop.preparationConsumer ?? 'agent',
    // A paired server's chat uploads the bytes; any other owner refuses with a notice.
    acceptsBrowserFiles: true,
    sequence,
    canAccept: (event) => {
      const claim = claimForTarget(event.target)
      return Boolean(claim && !claim.disabled)
    },
    captureDestination: (event) => {
      const claim = claimForTarget(event.target)
      if (!claim) {
        return
      }
      const files = event.dataTransfer?.files
      const accepted = files?.length && files.length <= NATIVE_FILE_DROP_MAX_PATHS
      if (accepted) {
        claim.scopeEditor?.()?.positionFileDrop?.(event)
      }
      const destination: Destination = {
        key: claim.destinationKey,
        drop: claim.captureExternalDrop()
      }
      if (
        claim.imageSlot &&
        accepted &&
        Array.from(files).every(
          ({ name }) => isAgentInlineImagePath(name) || isAgentConvertibleImagePath(name)
        )
      ) {
        if (hover?.kind === 'image' && hover.scope === claim.focusScopeKey) {
          destination.hint = { scope: claim.focusScopeKey, kind: 'preparing', count: files.length }
        }
        if (files.length === 1 && ownerRef.current) {
          destination.onImageReserved = captureImageDropMotion(ownerRef.current, event)
        }
      }
      clearHover()
      // Send must wait through path preparation, before the first pending chip exists.
      setPreparing((current) => [...current, destination])
      return destination
    },
    // An accepted drop belongs to the composer captured at drop time, which settles or reports it even if this pane is gone.
    isDestinationLive: ({ destination }) => destination !== undefined,
    onDrop: async (prepared, { destination }) => {
      for (const failure of prepared.failures) {
        const message = getNativeFileDropRejectionMessage(failure)
        toast.error(message.title, { description: message.description })
      }
      if (!destination) {
        return
      }
      const attached = destination.drop(prepared.paths, {
        storedChatImagePaths: prepared.storedChatImagePaths,
        onImageReserved: destination.onImageReserved
      })
      setPreparing((current) => current.filter((entry) => entry !== destination))
      await attached.finally(() => release(destination))
    }
  })
  const register = useMemo<RegisterPaneDropClaim>(
    () =>
      Object.assign(
        (next: NativeChatPaneDropRegistration) => {
          setRegistrations((current) => [...current, next])
          return () => {
            setRegistrations((current) => current.filter((entry) => entry !== next))
            clearHover()
          }
        },
        { clearHover }
      ),
    [clearHover]
  )
  const handlers = useMemo(
    () =>
      makeNativeChatPaneFileDropHandlers({
        getClaim: (event) => claimForTarget(event.target ?? null),
        clearHover,
        hover: showHover
      }),
    [claimForTarget, clearHover, showHover]
  )
  return (
    <NativeChatPaneFileDropContext.Provider value={register}>
      <div
        className={className}
        ref={attachOwner}
        {...handlers}
        onFocusCapture={(event) => {
          const field = event.target.closest<HTMLElement>('[data-native-chat-composer-scope]')
          if (field) {
            setActiveScope(field.dataset.nativeChatComposerScope ?? null)
          }
        }}
        onPointerDownCapture={(event) => {
          const field =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>('[data-native-chat-composer-scope]')
              : null
          if (field) {
            setActiveScope(field.dataset.nativeChatComposerScope ?? null)
          }
        }}
      >
        <PreparingDrops.Provider value={preparing}>
          <NativeChatFileDropHintContext.Provider value={hints}>
            {children}
          </NativeChatFileDropHintContext.Provider>
        </PreparingDrops.Provider>
        {hover?.kind === 'file' ? (
          <NativeChatPaneFileDropOverlay queuedMessage={hover.scope?.startsWith('queued-edit:')} />
        ) : null}
      </div>
    </NativeChatPaneFileDropContext.Provider>
  )
}
