/**
 * Orca Vault's in-page half. Runs in the guest's isolated world and exposes nothing to page
 * script: it only describes credential forms, reports what the user typed and submitted, and
 * applies a fill main hands it. Main owns origins and every decision.
 */
import {
  MAX_BROWSER_PASSWORD_CAPTURE_LENGTH,
  USERNAME_PICKER_PREFIX,
  type BrowserPasswordGuestCapture,
  type BrowserPasswordGuestPageForms,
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
import { createBrowserPasswordElementTokens } from './browser-password-element-tokens'
import {
  applyBrowserPasswordFill,
  isBrowserPasswordFillRequest
} from './browser-password-field-fill'
import { credentialFieldKind } from './browser-password-field-rules'
import { createBrowserPasswordFocusTracker } from './browser-password-focus-tracker'
import {
  createBrowserPasswordFormScanner,
  fieldRoleOf,
  formRootOf,
  inputFromEvent,
  type BrowserPasswordFormRoot,
  type DomPasswordField,
  type ScannedPasswordForm
} from './browser-password-form-scan'
import {
  PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS,
  PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS
} from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'
import { createBrowserPasswordSubmitTracker } from './browser-password-submit-tracker'

const TYPED_DEBOUNCE_MS = 300
const DOM_CHECK_DELAY_MS = 500
const PENDING_ADDED_NODE_LIMIT = 200
// Why: a page that keeps adding past the limit (feeds, dashboards) would otherwise walk the whole
// document every check; typing or focus still discovers a field's shadow roots right away.
const FULL_DOCUMENT_WALK_INTERVAL_MS = 5000
const OBSERVER_OPTIONS: MutationObserverInit = {
  subtree: true,
  childList: true,
  attributes: true,
  attributeOldValue: true,
  // Why these: `type` keeps show-password toggles classified; the rest change visibility.
  attributeFilter: ['type', 'style', 'class', 'hidden', 'disabled']
}

type RunningDetector = { fill: (payload: unknown) => void }

function enableReportsPageForms(payload: unknown): boolean {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'reportPageForms' in payload &&
    payload.reportPageForms === true
  )
}

type LoginEdits = {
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

function recordSubmission(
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

function recordEdit(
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

function reportOnDeparture(args: {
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
  // A later listener may cancel the navigation or handle it in the same document.
  const entry = window.navigation.currentEntry
  const onLeave = (leaving: BeforeUnloadEvent): void => {
    if (leaving.isTrusted && window.navigation.currentEntry === entry) {
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.navigationInput, { username, action })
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

function startDetector(port: BrowserPasswordGuestPort, reportsPageForms: boolean): RunningDetector {
  // Why only these values: page script can write any DOM value; only trusted input or our own fill is the user's.
  const trackedValues = new WeakMap<HTMLInputElement, string>()
  const valueOf = (input: HTMLInputElement): string => trackedValues.get(input) ?? ''
  const scanner = createBrowserPasswordFormScanner(valueOf)
  const fieldTokens = createBrowserPasswordElementTokens<HTMLInputElement>()
  let picker: { fields: WeakSet<HTMLInputElement>; requestId: string } | null = null
  const pickerTokens = createBrowserPasswordElementTokens<HTMLInputElement>(USERNAME_PICKER_PREFIX)
  let muted = false

  const trackedValueOf = (field: DomPasswordField | null): string | null =>
    field ? trackedValues.get(field.element) || null : null
  const captureOf = (form: ScannedPasswordForm): BrowserPasswordGuestCapture => ({
    ...scanner.summaryOf(form),
    username: trackedValueOf(form.parsed.username),
    password: trackedValueOf(form.parsed.password),
    newPassword: trackedValueOf(form.parsed.newPassword)
  })

  const edits: LoginEdits = { forms: new WeakMap() }
  const readEdit = (input: HTMLInputElement | null) => {
    const form = input?.isConnected ? scanner.scanFormOf(input) : null
    return {
      capture: input && form && fieldRoleOf(form, input) ? captureOf(form) : null,
      hasForm: !!form
    }
  }
  let typedTimer: ReturnType<typeof setTimeout> | null = null
  let typedInput: HTMLInputElement | null = null
  const flushTyped = (): void => {
    if (typedTimer !== null) {
      clearTimeout(typedTimer)
      typedTimer = null
    }
    const { capture } = readEdit(typedInput)
    if (typedInput) {
      recordEdit(
        edits,
        typedInput,
        capture,
        submits.watchStateFor(typedInput),
        scanner.isPasswordField
      )
    }
    typedInput = null
    if (capture) {
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.typed, capture)
    }
  }
  const onInput = (event: Event): void => {
    const input = event.isTrusted ? inputFromEvent(event) : null
    if (!input) {
      return
    }
    observeShadowRoots(input)
    if (picker?.fields.has(input)) {
      const { requestId } = picker
      picker = null
      // The first edit invalidates the pick. This form does not otherwise report a username.
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.usernamePicked, {
        requestId,
        matches: false
      })
    }
    const changedValue = trackedValues.get(input) !== input.value
    trackedValues.set(input, input.value)
    const editState = changedValue ? submits.editedSubmission(input, input.value) : null
    if (input.form && typedInput !== input) {
      edits.forms.set(input.form, new WeakRef(input))
    }
    if (typedInput && typedInput !== input && formRootOf(typedInput) !== formRootOf(input)) {
      flushTyped()
    }
    typedInput = input
    if (editState === 'restored') {
      flushTyped()
      return
    }
    if (typedTimer !== null) {
      clearTimeout(typedTimer)
    }
    typedTimer = setTimeout(flushTyped, TYPED_DEBOUNCE_MS)
  }

  let awaitingInitialForms = reportsPageForms
  const submits = createBrowserPasswordSubmitTracker({
    port,
    scanner,
    captureOf,
    reportNavigationInput: (event, pending, watchedEdited) =>
      reportOnDeparture({
        port,
        event,
        pending,
        watchedEdited: Boolean(watchedEdited),
        typedInput,
        edits,
        isPasswordField: scanner.isPasswordField,
        readEdit
      }),
    onSubmitted(form, payload) {
      const accepted = recordSubmission(edits, form, payload)
      if (picker && accepted && payload.username) {
        const input = form.parsed.username?.element
        if (input && picker.fields.has(input)) {
          picker.fields = new WeakSet([input])
        } else {
          picker = null
        }
      }
    },
    onEditedDiscarded(reason) {
      edits.invalidated = reason === 'sticky' ? 'sticky' : (edits.invalidated ?? 'retry')
    },
    flushTyped,
    onNavigate: () => {
      // The rejected login form can leave again before the first debounced scan.
      if (awaitingInitialForms) {
        snapshotPageForms()
      }
    },
    prepareScan: () => discoverAddedShadowRoots()
  })
  const focus = createBrowserPasswordFocusTracker({
    port,
    scanner,
    tokenFor: (input, pickerOnly) => (pickerOnly ? pickerTokens : fieldTokens).tokenFor(input),
    isMuted: () => muted
  })

  let lastPageForms = JSON.stringify([])
  const snapshotPageForms = (): void => {
    // Main reads page forms only while judging a login that navigated here; elsewhere a scan forces layout for nothing.
    if (!reportsPageForms) {
      return
    }
    awaitingInitialForms = false
    const payload: BrowserPasswordGuestPageForms = {
      forms: scanner.hasAnyInput() ? scanner.scan().map(scanner.summaryOf) : []
    }
    const serialized = JSON.stringify(payload.forms)
    if (serialized !== lastPageForms) {
      lastPageForms = serialized
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.pageForms, payload)
    }
  }

  let domCheckTimer: ReturnType<typeof setTimeout> | null = null
  const pendingAddedNodes: Node[] = []
  let addedNodesOverflowed = false
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.attributeName === 'type' && record.target instanceof HTMLInputElement) {
          scanner.noteTypeChange(record.target, record.oldValue)
        }
      } else if (addedNodesOverflowed) {
        // The pending whole-document walk already covers these.
      } else if (pendingAddedNodes.length + record.addedNodes.length <= PENDING_ADDED_NODE_LIMIT) {
        pendingAddedNodes.push(...record.addedNodes)
      } else {
        addedNodesOverflowed = true
        pendingAddedNodes.length = 0
      }
    }
    // Why not re-armed per batch: a page that never stops mutating would otherwise never be checked.
    domCheckTimer ??= setTimeout(runDomCheck, DOM_CHECK_DELAY_MS)
  })
  const observeShadowRoots = (node: Node): void => {
    for (const root of scanner.discoverShadowRoots(node)) {
      observer.observe(root, OBSERVER_OPTIONS)
    }
  }
  let lastFullDocumentWalkAt = Date.now()
  let fullDocumentWalkTimer: ReturnType<typeof setTimeout> | null = null
  const walkWholeDocument = (): void => {
    if (fullDocumentWalkTimer !== null) {
      clearTimeout(fullDocumentWalkTimer)
      fullDocumentWalkTimer = null
    }
    addedNodesOverflowed = false
    lastFullDocumentWalkAt = Date.now()
    observeShadowRoots(document)
  }
  const discoverAddedShadowRoots = (): void => {
    if (addedNodesOverflowed) {
      const wait = lastFullDocumentWalkAt + FULL_DOCUMENT_WALK_INTERVAL_MS - Date.now()
      if (wait <= 0) {
        walkWholeDocument()
      } else {
        // Own timer, so form-gone and page-form checks keep their cadence meanwhile.
        fullDocumentWalkTimer ??= setTimeout(walkWholeDocument, wait)
      }
      return
    }
    for (const node of pendingAddedNodes.splice(0)) {
      if (node.isConnected && node.nodeType === Node.ELEMENT_NODE) {
        observeShadowRoots(node)
      }
    }
  }
  function runDomCheck(): void {
    domCheckTimer = null
    discoverAddedShadowRoots()
    submits.checkFormGone()
    snapshotPageForms()
  }

  const fill = (payload: unknown): void => {
    if (!isBrowserPasswordFillRequest(payload)) {
      return
    }
    muted = true
    let focusedByFill: HTMLInputElement | null = null
    try {
      const pickerTarget = pickerTokens.resolve(payload.fieldToken)
      const result = applyBrowserPasswordFill(payload, {
        scanner,
        resolveField: fieldTokens.resolve,
        pickerTarget,
        focusField: (input) => {
          focusedByFill = input
          input.focus()
        },
        recordFilledValue: (input, value) => {
          trackedValues.set(input, value)
          if (input === pickerTarget) {
            const { requestId } = payload
            // Editing any unresolved choice on this page can change which account signed in.
            const fields = picker?.fields ?? new WeakSet<HTMLInputElement>()
            fields.add(input)
            picker = { fields, requestId }
            port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.usernamePicked, {
              requestId,
              matches:
                value.length <= MAX_BROWSER_PASSWORD_CAPTURE_LENGTH && value === payload.username
            })
          }
        }
      })
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.fillResult, result)
    } finally {
      muted = false
    }
    focus.onFilled(focusedByFill)
  }

  const onFocusIn = (event: Event): void => {
    const input = event.isTrusted ? inputFromEvent(event) : null
    if (input) {
      observeShadowRoots(input)
    }
    focus.onFocusIn(event)
  }

  scanner.notePasswordInputs(document.querySelectorAll('input'))
  observer.observe(document, OBSERVER_OPTIONS)
  observeShadowRoots(document)
  // Why capture: page handlers must not be able to stop these before we see them.
  document.addEventListener('input', onInput, true)
  document.addEventListener('submit', submits.onSubmit, true)
  document.addEventListener('keydown', submits.onKeyDown, true)
  document.addEventListener('click', submits.onClick, true)
  document.addEventListener('click', focus.onClick, true)
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('focusout', focus.onFocusOut, true)
  window.addEventListener(
    'pagehide',
    (event) => {
      if (event.isTrusted) {
        submits.reset()
      }
    },
    true
  )
  domCheckTimer = setTimeout(runDomCheck, DOM_CHECK_DELAY_MS)

  return { fill }
}

/** Until main enables this document, the only things installed are these two listeners. */
export function installBrowserPasswordDetector(port: BrowserPasswordGuestPort): void {
  // Why: subframes never get this preload today; refuse anyway so a policy change can't widen it.
  if (window.top !== window) {
    return
  }
  let running: RunningDetector | null = null
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.enable, (payload) => {
    running ??= startDetector(port, enableReportsPageForms(payload))
  })
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.fill, (payload) => running?.fill(payload))
}
