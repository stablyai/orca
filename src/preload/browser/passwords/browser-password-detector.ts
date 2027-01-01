/**
 * Orca Vault's in-page half. Runs in the guest's isolated world and exposes nothing to page
 * script: it only describes credential forms, reports what the user typed and submitted, and
 * applies a fill main hands it. Main owns origins and every decision.
 */
import type {
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestPageForms
} from '../../../shared/browser/passwords/browser-passwords-types'
import {
  createBrowserPasswordAgentDocument,
  type BrowserPasswordAgentDocument
} from './browser-password-agent-document'
import {
  applyBrowserPasswordAgentFill,
  isBrowserPasswordAgentFillRequest,
  pageShowsLoginChallenge
} from './browser-password-agent-fill'
import { createBrowserPasswordElementTokens } from './browser-password-element-tokens'
import {
  applyBrowserPasswordFill,
  isBrowserPasswordFillRequest
} from './browser-password-field-fill'
import { createBrowserPasswordFocusTracker } from './browser-password-focus-tracker'
import {
  createBrowserPasswordFormScanner,
  fieldRoleOf,
  formRootOf,
  inputFromEvent,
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

type RunningDetector = {
  fill: (payload: unknown) => void
  agentFill: (payload: unknown) => void
}

function enableReportsPageForms(payload: unknown): boolean {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'reportPageForms' in payload &&
    payload.reportPageForms === true
  )
}

function startDetector(
  port: BrowserPasswordGuestPort,
  reportsPageForms: boolean,
  agentDocument: BrowserPasswordAgentDocument
): RunningDetector {
  // Why only these values: page script can write any DOM value; only trusted input or our own fill is the user's.
  const trackedValues = new WeakMap<HTMLInputElement, string>()
  const valueOf = (input: HTMLInputElement): string => trackedValues.get(input) ?? ''
  const scanner = createBrowserPasswordFormScanner(valueOf)
  const fieldTokens = createBrowserPasswordElementTokens<HTMLInputElement>()
  let muted = false

  const trackedValueOf = (field: DomPasswordField | null): string | null =>
    field ? trackedValues.get(field.element) || null : null
  const captureOf = (form: ScannedPasswordForm): BrowserPasswordGuestCapture => ({
    ...scanner.summaryOf(form),
    username: trackedValueOf(form.parsed.username),
    password: trackedValueOf(form.parsed.password),
    newPassword: trackedValueOf(form.parsed.newPassword)
  })

  let typedTimer: ReturnType<typeof setTimeout> | null = null
  let typedInput: HTMLInputElement | null = null
  const flushTyped = (): void => {
    if (typedTimer !== null) {
      clearTimeout(typedTimer)
      typedTimer = null
    }
    const input = typedInput
    typedInput = null
    const form = input?.isConnected ? scanner.scanFormOf(input) : null
    if (input && form && fieldRoleOf(form, input)) {
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.typed, captureOf(form))
    }
  }
  const onInput = (event: Event): void => {
    const input = event.isTrusted ? inputFromEvent(event) : null
    if (!input) {
      return
    }
    observeShadowRoots(input)
    trackedValues.set(input, input.value)
    if (typedInput && typedInput !== input && formRootOf(typedInput) !== formRootOf(input)) {
      flushTyped()
    }
    typedInput = input
    if (typedTimer !== null) {
      clearTimeout(typedTimer)
    }
    typedTimer = setTimeout(flushTyped, TYPED_DEBOUNCE_MS)
  }

  const submits = createBrowserPasswordSubmitTracker({
    port,
    scanner,
    captureOf,
    flushTyped,
    prepareScan: () => discoverAddedShadowRoots()
  })
  const focus = createBrowserPasswordFocusTracker({
    port,
    scanner,
    tokenFor: fieldTokens.tokenFor,
    isMuted: () => muted
  })

  let lastPageForms = JSON.stringify([])
  const snapshotPageForms = (): void => {
    // Main reads page forms only while judging a login that navigated here; elsewhere a scan forces layout for nothing.
    if (!reportsPageForms) {
      return
    }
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
    let filled: HTMLInputElement | null = null
    try {
      const result = applyBrowserPasswordFill(payload, {
        scanner,
        resolveField: fieldTokens.resolve,
        recordFilledValue: (input, value) => {
          trackedValues.set(input, value)
          filled = input
        }
      })
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.fillResult, result)
    } finally {
      muted = false
    }
    focus.onFilled(filled)
  }

  const agentFill = (payload: unknown): void => {
    if (!isBrowserPasswordAgentFillRequest(payload)) {
      return
    }
    muted = true
    try {
      const result = applyBrowserPasswordAgentFill(payload, {
        scanner,
        recordFilledValue: (input, value) => {
          trackedValues.set(input, value)
          agentDocument.noteWritten(input, value)
        },
        reportSubmitted: submits.reportAgentSubmit
      })
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentFillResult, result)
    } finally {
      muted = false
    }
    // No field to re-offer logins on: the agent, not the user, picked this login.
    focus.onFilled(null)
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

  return { fill, agentFill }
}

/** Until main enables this document, the only things installed are these listeners. */
export function installBrowserPasswordDetector(port: BrowserPasswordGuestPort): void {
  // Why: subframes never get this preload today; refuse anyway so a policy change can't widen it.
  if (window.top !== window) {
    return
  }
  let running: RunningDetector | null = null
  const agentDocument = createBrowserPasswordAgentDocument(port)
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.enable, (payload) => {
    running ??= startDetector(port, enableReportsPageForms(payload), agentDocument)
  })
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.fill, (payload) => running?.fill(payload))
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentFill, (payload) =>
    running?.agentFill(payload)
  )
  // Why without the detector running: main asks right as a document becomes current again.
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentDocument, agentDocument.answer)
  // Why without the detector running: the document a login lands on is probed before main enables it.
  port.on(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentProbe, (payload) => {
    const requestId =
      typeof payload === 'object' && payload !== null && 'requestId' in payload
        ? payload.requestId
        : null
    if (typeof requestId === 'string') {
      port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.agentProbeResult, {
        requestId,
        challenge: pageShowsLoginChallenge(document)
      })
    }
  })
}
