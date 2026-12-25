import {
  readCustomEditorKeyChord,
  type CustomEditorDocument
} from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import {
  pluginEvent,
  type PluginEnvelope,
  type PluginEvent
} from '../../../../../shared/plugins/frames/plugin-protocol'
import type { PluginFrameMessageContext } from '../../plugins/frames/plugin-frame-host-lanes'
import type {
  CustomEditorBinaryDocument,
  CustomEditorHostOptions
} from './plugin-custom-editor-host-types'

/** Sends a detached copy so remounting the frame keeps the caller's bytes intact. */
export function postCustomEditorBinaryDocument(
  postDocument: (document: CustomEditorDocument, transfer?: Transferable[]) => void,
  version: number,
  readOnly: boolean,
  binary: CustomEditorBinaryDocument
): void {
  const bytes = binary.bytes.slice().buffer
  postDocument(
    { version, readOnly, fileType: binary.fileType, content: { kind: 'bytes', bytes } },
    [bytes]
  )
}

/** Buffers a single `editor.navigate` locator until the frame is ready and has a live window. */
export function createPendingEditorNavigation(
  post: (message: PluginEnvelope) => void,
  canSend: () => boolean
) {
  let pending: { locator: string; onDelivered?: () => void } | null = null
  const flush = (): void => {
    if (!pending || !canSend()) {
      return
    }
    const { locator, onDelivered } = pending
    pending = null
    post(pluginEvent(FRAME_EVENTS.editorNavigate, { locator }))
    onDelivered?.()
  }
  return {
    queue(locator: string, onDelivered?: () => void): void {
      pending = { locator, onDelivered }
      flush()
    },
    flush,
    clear(): void {
      pending = null
    }
  }
}

/** A custom editor frame's own events. True when it announced that its session merges outside
 *  changes, which the host remembers for the frame's life. */
export function handleCustomEditorFrameEvent(
  event: PluginEvent,
  context: PluginFrameMessageContext,
  options: Pick<CustomEditorHostOptions, 'onFrameProgress' | 'onKeyChord' | 'onMergesOutside'>
): boolean {
  if (event.event === FRAME_EVENTS.editorMerges) {
    options.onMergesOutside?.()
    return true
  }
  if (event.event === FRAME_EVENTS.editorSubscribed) {
    options.onFrameProgress?.('subscribed')
    return false
  }
  const chord =
    event.event === FRAME_EVENTS.editorKeydown ? readCustomEditorKeyChord(event.payload) : null
  if (chord) {
    options.onKeyChord?.(chord, context)
  }
  return false
}
