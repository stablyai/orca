/**
 * Tracks unsubmitted and invalid credential edits in the guest so cross-document departures
 * within the typing debounce can veto ambiguous save-password offers without exposing passwords.
 */
import {
  MAX_BROWSER_PASSWORD_CAPTURE_LENGTH,
  type BrowserPasswordGuestCapture,
  type BrowserPasswordGuestSubmitted
} from '#shared/browser/passwords/browser-passwords-types'
import {
  BROWSER_PASSWORD_RETRACTION_MS,
  samePasswordInput,
  webEndpoint
} from '#shared/browser/passwords/browser-password-same-form'
import {
  readBrowserPasswordCapture,
  readBrowserPasswordSubmitted
} from '#shared/browser/passwords/browser-password-guest-payloads'
import { credentialFieldKind } from './browser-password-field-rules'
import {
  formRootOf,
  type BrowserPasswordFormRoot,
  type ScannedPasswordForm
} from './browser-password-form-scan'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'

export type LoginEdits = {
  submittedLogin?: {
    root: WeakRef<BrowserPasswordFormRoot>
    at: number
    action: string | null
    usernameFieldName: string | null
    passwordFieldName: string | null
  }
  invalidated?: 'retry' | 'sticky'
  unsubmitted?: {
    field: WeakRef<HTMLInputElement>
    reportedRoot?: WeakRef<BrowserPasswordFormRoot>
    retry: boolean
  }
  forms: WeakMap<HTMLFormElement, WeakRef<HTMLInputElement>>
}

export function recordSubmission(
  edits: LoginEdits,
  form: ScannedPasswordForm,
  payload: BrowserPasswordGuestSubmitted
): boolean {
  if (!readBrowserPasswordSubmitted(payload)) {
    edits.invalidated = 'sticky'
    return false
  }
  if (payload.password || payload.newPassword) {
    edits.submittedLogin = {
      root: new WeakRef(form.root),
      at: performance.now(),
      action: webEndpoint(payload.action),
      usernameFieldName: payload.usernameFieldName,
      passwordFieldName: payload.passwordFieldName
    }
    edits.invalidated = undefined
    edits.unsubmitted = undefined
  }
  if (form.root instanceof HTMLFormElement) {
    edits.forms.delete(form.root)
  }
  return true
}

export function recordEdit(
  edits: LoginEdits,
  input: HTMLInputElement,
  capture: BrowserPasswordGuestCapture | null,
  watch: { hasActiveWatch: boolean; watchesField: boolean },
  isPasswordField: (input: HTMLInputElement) => boolean
): void {
  const last = edits.submittedLogin
  const root = last?.root.deref()
  if (!capture?.password && !capture?.newPassword) {
    if (
      last &&
      !watch.watchesField &&
      isPasswordField(input) &&
      credentialFieldKind(input) === 'credential'
    ) {
      const sameForm =
        root instanceof HTMLFormElement && root.isConnected && root === formRootOf(input)
      edits.invalidated =
        sameForm && !watch.hasActiveWatch ? (edits.invalidated ?? 'retry') : 'sticky'
    }
    return
  }
  const reported = !!readBrowserPasswordCapture(capture)
  // Only a still-mounted form has a stable identity. Formless inputs all share the document.
  const retry =
    !!last &&
    reported &&
    (root instanceof HTMLFormElement && root.isConnected
      ? root === formRootOf(input)
      : last.action === webEndpoint(capture.action) &&
        last.usernameFieldName === capture.usernameFieldName &&
        last.passwordFieldName === capture.passwordFieldName)
  const expired = last && reported && performance.now() - last.at >= BROWSER_PASSWORD_RETRACTION_MS
  if (expired) {
    edits.submittedLogin = undefined
  }
  if (!reported && last && !expired && !watch.watchesField) {
    edits.invalidated = 'sticky'
  }
  if (reported && (!last || expired || (retry && edits.invalidated !== 'sticky'))) {
    edits.invalidated = undefined
  }
  edits.unsubmitted = {
    field: new WeakRef(input),
    reportedRoot: reported ? new WeakRef(input.form ?? input.ownerDocument) : undefined,
    retry
  }
}

function departureInput(
  event: NavigateEvent,
  pending: BrowserPasswordGuestCapture | undefined,
  typedInput: HTMLInputElement | null,
  edits: LoginEdits
) {
  const source = event.sourceElement
  const root =
    source instanceof HTMLButtonElement || source instanceof HTMLInputElement ? source.form : source
  const native = root instanceof HTMLFormElement ? edits.forms.get(root)?.deref() : null
  const { unsubmitted } = edits
  const previous = unsubmitted?.field.deref() ?? null
  const reported = unsubmitted?.reportedRoot ? previous : undefined
  const input = native ?? (pending ? (typedInput ?? (reported ? null : previous)) : null)
  const sameForm = native && unsubmitted?.reportedRoot?.deref() === root
  return { source, native, input, reported, sameForm }
}

export function reportOnDeparture(args: {
  port: BrowserPasswordGuestPort
  event: NavigateEvent
  pending: BrowserPasswordGuestCapture | undefined
  watchedEdited: boolean
  typedInput: HTMLInputElement | null
  edits: LoginEdits
  isPasswordField: (input: HTMLInputElement) => boolean
  readEdit: (input: HTMLInputElement | null) => {
    capture: BrowserPasswordGuestCapture | null
    hasForm: boolean
  }
}): void {
  const { port, event, pending, watchedEdited, typedInput, edits, isPasswordField, readEdit } = args
  const invalidated = Boolean(edits.invalidated || watchedEdited)
  const { unsubmitted, submittedLogin } = edits
  const { source, native, input, reported, sameForm } = departureInput(
    event,
    pending,
    typedInput,
    edits
  )
  const { capture, hasForm } = readEdit(input)
  // A form with only a verification code can complete the preceding login.
  if (!hasForm && native && !invalidated && credentialFieldKind(native) === 'verification') {
    return
  }
  const newerInput = native && native === typedInput && !!capture
  const name =
    native && (!sameForm || newerInput) && capture?.kind === 'username-only'
      ? capture.username
      : null
  const username = name && name.length <= MAX_BROWSER_PASSWORD_CAPTURE_LENGTH ? name : null
  const changed =
    pending &&
    input &&
    (input === typedInput || input !== reported) &&
    (capture
      ? !samePasswordInput(pending, capture)
      : isPasswordField(input) && credentialFieldKind(input) === 'credential')
  const unrelated =
    !pending &&
    (native
      ? (unsubmitted && !sameForm) || ((submittedLogin || unsubmitted) && newerInput)
      : unsubmitted && submittedLogin && (source || !unsubmitted.retry))
  if (!name && !changed && !unrelated && !invalidated) {
    return
  }
  const action = invalidated ? null : webEndpoint(capture?.action)
  const formSignature = invalidated ? null : (capture?.formSignature ?? null)
  // A later listener may cancel the navigation or handle it in the same document.
  const entry = window.navigation.currentEntry
  const onLeave = (leaving: BeforeUnloadEvent): void => {
    if (leaving.isTrusted && window.navigation.currentEntry === entry) {
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.navigationInput, {
        username,
        action,
        formSignature
      })
    }
  }
  const once = { once: true, signal: event.signal }
  window.addEventListener('beforeunload', onLeave, { ...once, capture: true })
  window.navigation.addEventListener(
    'currententrychange',
    () => window.removeEventListener('beforeunload', onLeave, true),
    once
  )
}
