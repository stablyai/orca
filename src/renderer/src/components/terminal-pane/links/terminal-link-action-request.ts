import type { TerminalLinkPointerGesture } from './gestures/terminal-link-pointer-gesture'
import {
  isTerminalLinkActionActivation,
  isTerminalMiddleClickActivation
} from './gestures/terminal-link-activation'
import type { TerminalLinkClickBehavior } from './gestures/terminal-link-click-behavior'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { FileLinkTarget } from './files/terminal-file-link-target'

export type TerminalLinkActionRequest = LinkActionRequest & {
  paneId: number
  filePreviewTarget?: FileLinkTarget
}

export type TerminalLinkActionRequester = (request: TerminalLinkActionRequest) => void

export type TerminalLinkActionContext = {
  paneId: number
  pointerGesture: TerminalLinkPointerGesture
  claimPtyMouse: () => boolean
  request: TerminalLinkActionRequester
  focusTerminal: () => void
  plainClickBehavior?: TerminalLinkClickBehavior
  middleClickBehavior?: TerminalLinkClickBehavior
  /** The host running the pane's shell; absent reads as not this machine. */
  sourceOwner?: HttpLinkSourceOwner
}

type LinkActionDetails = Pick<
  TerminalLinkActionRequest,
  | 'destination'
  | 'copyValue'
  | 'kind'
  | 'primary'
  | 'alternate'
  | 'secondaryActions'
  | 'filePreviewTarget'
> & {
  /** Runs only once the actions are shown, so a click that just opens the link asks nothing. */
  lookUpCopyValue?: () => Promise<string>
}

export function requestTerminalLinkAction(
  event: MouseEvent | undefined,
  context: TerminalLinkActionContext | null | undefined,
  { lookUpCopyValue, ...details }: LinkActionDetails
): boolean {
  if (
    !event ||
    !context ||
    !(
      (isTerminalLinkActionActivation(event) && context.plainClickBehavior !== 'none') ||
      (isTerminalMiddleClickActivation(event) && context.middleClickBehavior !== 'none')
    ) ||
    !context.pointerGesture.canRequestAction(event)
  ) {
    return false
  }

  if (!context.claimPtyMouse()) {
    return false
  }
  event.preventDefault()
  const middleClick = isTerminalMiddleClickActivation(event)
  if ((middleClick ? context.middleClickBehavior : context.plainClickBehavior) === 'open') {
    context.focusTerminal()
    details.primary?.run()
    return true
  }
  if (middleClick && context.middleClickBehavior !== 'actions') {
    return false
  }
  context.request({
    ...details,
    ...(lookUpCopyValue ? { pendingCopyValue: lookUpCopyValue() } : {}),
    paneId: context.paneId,
    anchorX: event.clientX,
    anchorY: event.clientY,
    restoreFocus: context.focusTerminal
  })
  return true
}
