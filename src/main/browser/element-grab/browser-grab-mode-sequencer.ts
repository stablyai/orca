import { browserManager } from '../guest-lifecycle/manager/browser-manager'
import type { BrowserSetGrabModeResult } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserCleanPageCapture } from '#shared/browser/element-grab/browser-grab-clean-capture'
import { grabDocumentScope, retireGrabOverlay } from './grab-guest-execution'
import {
  grabModeIntents as intents,
  grabModeOperationByPageId,
  grabModeOwners as owners,
  dropGrabModeOwner,
  retireGrabModeAdmission,
  queueGrabModeOperation,
  supersededGrabMode,
  type GrabModeOwner as ModeOwner
} from './browser-grab-mode-admission'

type ModeOptions = {
  requestId?: string
  paletteKeys?: boolean
  owner?: string
  destination?: Electron.WebContents
  onPolicyRetired?: () => void
  /** Ends the picker when `signal` aborts, and reports whichever end comes first. */
  hold?: { signal: AbortSignal; released: () => void }
  afterClean?: (guest: Electron.WebContents, signal: AbortSignal) => Promise<boolean>
}

/** The same bounded request/document owner for a local renderer or an authorized runtime viewer. */
export async function setBrowserGrabMode(
  browserPageId: string,
  enabled: boolean,
  resolveGuest: () => Electron.WebContents | null,
  waitForGuest?: (signal: AbortSignal) => Promise<void>,
  options: ModeOptions = {}
): Promise<BrowserSetGrabModeResult> {
  const previous = owners.get(browserPageId)
  const identity = options.owner ?? 'runtime'
  if (previous && previous.identity !== identity && !resolveGuest()) {
    return { ok: false, reason: 'not-authorized' }
  }
  const owner: ModeOwner = { requestId: options.requestId, identity, armed: false }
  const intent = { enabled }
  const isCurrent = (): boolean => intents.get(browserPageId) === intent
  const admit = (): void => {
    dropGrabModeOwner(browserPageId)
    owners.set(browserPageId, owner)
    intents.set(browserPageId, intent)
  }
  return queueGrabModeOperation(
    browserPageId,
    async (signal) => {
      let guest = resolveGuest()
      if (!guest && enabled && waitForGuest) {
        await waitForGuest(signal).catch(() => {})
        guest = resolveGuest()
      }
      if (!guest && owners.get(browserPageId) === owner) {
        // No page to arm (it closed, or the wait gave up): nothing will ever retire this owner.
        dropGrabModeOwner(browserPageId)
      }
      if (!isCurrent() || signal.aborted) {
        return supersededGrabMode()
      }
      if (!guest) {
        return enabled ? supersededGrabMode() : { ok: true, clean: false }
      }
      owner.scope = grabDocumentScope(guest)
      const success = await browserManager.grab.setGrabMode(
        browserPageId,
        enabled,
        guest,
        options.destination,
        () => resolveGuest() === guest,
        signal,
        () => {
          if (owners.get(browserPageId) === owner) {
            options.onPolicyRetired?.()
          }
        },
        options.paletteKeys
      )
      if (!isCurrent() || signal.aborted) {
        return supersededGrabMode()
      }
      owner.armed = success && enabled
      if (owner.armed && options.hold) {
        const { scope } = owner
        const { signal: viewer, released } = options.hold
        const leave = (): void => {
          cancelBrowserGrabMode(browserPageId, resolveGuest, options.requestId, identity)
        }
        owner.release = scope.onRetired = (): void => {
          owner.release = scope.onRetired = undefined
          viewer.removeEventListener('abort', leave)
          released()
        }
        viewer.addEventListener('abort', leave, { once: true })
      }
      // Still inside this admission: a later arm waits for the capture and supersedes its result.
      if (success && !enabled && options.afterClean) {
        const captured = await options.afterClean(guest, signal)
        if (
          !captured ||
          !isCurrent() ||
          signal.aborted ||
          owner.scope?.current !== true ||
          owner.scope !== grabDocumentScope(guest) ||
          resolveGuest() !== guest
        ) {
          return supersededGrabMode()
        }
      }
      return success ? { ok: true, clean: !enabled } : { ok: false, reason: 'injection-failed' }
    },
    admit
  ).finally(() => {
    if (isCurrent()) {
      intents.delete(browserPageId)
    }
  })
}

/** Draw's page image of the very document and guest this request cleaned, never one a later arm touched. */
export async function captureCleanBrowserPage(
  browserPageId: string,
  resolveGuest: () => Electron.WebContents | null,
  options: ModeOptions = {}
): Promise<BrowserCleanPageCapture | null> {
  let image: BrowserCleanPageCapture | null = null
  const result = await setBrowserGrabMode(browserPageId, false, resolveGuest, undefined, {
    ...options,
    afterClean: async (guest, signal) => {
      image = await browserManager.grab.captureCleanPage(guest, signal)
      return image !== null
    }
  })
  return result.ok && result.clean === true ? image : null
}

export function isCurrentBrowserGrabRequest(
  browserPageId: string,
  guest: Electron.WebContents,
  requestId: string | undefined,
  identity: string
): boolean {
  if (requestId === undefined) {
    return true
  }
  const owner = owners.get(browserPageId)
  return (
    owner?.requestId === requestId &&
    owner.identity === identity &&
    owner.armed &&
    owner.scope?.current === true &&
    owner.scope === grabDocumentScope(guest)
  )
}

export function cancelBrowserGrabMode(
  browserPageId: string,
  resolveGuest: () => Electron.WebContents | null,
  requestId: string | undefined,
  identity: string
): boolean {
  const owner = owners.get(browserPageId)
  const guest = resolveGuest()
  if (requestId !== undefined) {
    if (!owner || owner.requestId !== requestId || owner.identity !== identity) {
      return false
    }
  } else if (!guest) {
    return false
  }
  const admission = grabModeOperationByPageId.get(browserPageId)
  if (admission) {
    retireGrabModeAdmission(admission)
  }
  intents.delete(browserPageId)
  if (owner?.scope) {
    retireGrabOverlay(owner.scope)
  }
  dropGrabModeOwner(browserPageId)
  // A request-bound cancel reaches page work only on the registration that request bound.
  if (
    requestId === undefined ||
    (guest && owner?.scope?.current === true && owner.scope === grabDocumentScope(guest))
  ) {
    browserManager.grab.cancelGrabOp(browserPageId, 'user')
  }
  return true
}
