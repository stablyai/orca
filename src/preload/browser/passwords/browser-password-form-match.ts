import type { BrowserPasswordFormSummary } from '../../../shared/browser/passwords/browser-passwords-types'
import {
  isSameBrowserPasswordForm,
  isSamePasswordFormKind
} from '../../../shared/browser/passwords/browser-password-same-form'
import {
  actionOf,
  isRenderedElement,
  type BrowserPasswordFormRoot,
  type BrowserPasswordFormScanner,
  type ScannedPasswordForm
} from './browser-password-form-scan'

export type WatchedFormSnapshot = {
  // WeakRefs let unmounted login subtrees and their trackedValues password entries GC immediately.
  root: WeakRef<BrowserPasswordFormRoot>
  isFormRoot: boolean
  summary: BrowserPasswordFormSummary
  hasUsernameField: boolean
  usernameAttrName: string
  passwordAttrName: string
  passwordId: string
  passwordDescriptor: string
  fields: WeakRef<HTMLInputElement>[]
}

// React 18 (:r0:), React 19 (_r_0_), MUI/Radix/Mantine/counter IDs carry digits or :r/_r_ tokens.
const GENERATED_ID_PATTERN = /^[:_]?r[a-z0-9_]*[:_]$|\d/i

function passwordFieldDescriptorOf(form: ScannedPasswordForm): string {
  const field = form.parsed.password ?? form.parsed.newPassword
  if (!field) {
    return ''
  }
  return [field.labelText, field.placeholder, field.ariaLabel, field.autocomplete]
    .map((part) => part.trim().toLowerCase())
    .join('\0')
}

export function snapshotWatchedForm(
  form: ScannedPasswordForm,
  summary: BrowserPasswordFormSummary
): WatchedFormSnapshot {
  const { parsed } = form
  const passwordField = parsed.password ?? parsed.newPassword
  return {
    root: new WeakRef(form.root),
    isFormRoot: form.root instanceof HTMLFormElement,
    summary,
    hasUsernameField: parsed.username !== null,
    usernameAttrName: parsed.username?.name ?? '',
    passwordAttrName: passwordField?.name ?? '',
    passwordId: passwordField?.id ?? '',
    passwordDescriptor: passwordFieldDescriptorOf(form),
    fields: [parsed.username, parsed.password, parsed.newPassword, parsed.confirmPassword]
      .filter((field) => field !== null)
      .map((field) => new WeakRef(field.element))
  }
}

export function isWatchedFormOffScreen(snapshot: WatchedFormSnapshot): boolean {
  const root = snapshot.root.deref()
  if (snapshot.isFormRoot && (!root || !(root instanceof HTMLFormElement) || !root.isConnected)) {
    return true
  }
  return snapshot.fields.every((ref) => {
    const field = ref.deref()
    // Why not `disabled`: many forms disable their fields while the login request runs.
    return !field || !field.isConnected || !isRenderedElement(field)
  })
}

function hasVisibleCredentialField(form: ScannedPasswordForm): boolean {
  const { parsed } = form
  const passwords = [parsed.password, parsed.newPassword, parsed.confirmPassword].filter(
    (field) => field !== null
  )
  return passwords.length > 0
    ? passwords.some((field) => field.visible)
    : parsed.username?.visible === true
}

function isSameRemountedUnnamedOrGeneratedIdForm(
  candidate: ScannedPasswordForm,
  candidateSummary: BrowserPasswordFormSummary,
  snapshot: WatchedFormSnapshot
): boolean {
  if (
    snapshot.passwordAttrName !== '' ||
    snapshot.summary.action !== null ||
    candidateSummary.action !== null ||
    candidate.root instanceof HTMLFormElement !== snapshot.isFormRoot ||
    !isSamePasswordFormKind(candidateSummary.kind, snapshot.summary.kind)
  ) {
    return false
  }
  const candidatePassword = candidate.parsed.password ?? candidate.parsed.newPassword
  if (!candidatePassword || candidatePassword.name !== '') {
    return false
  }
  // Distinct static semantic IDs (e.g. login-password vs webhook-secret) are different fields;
  // allow only both-empty IDs or generated IDs (e.g. React useId / MUI counter IDs).
  if (
    snapshot.passwordId !== candidatePassword.id &&
    !(
      GENERATED_ID_PATTERN.test(snapshot.passwordId) &&
      GENERATED_ID_PATTERN.test(candidatePassword.id)
    )
  ) {
    return false
  }
  const candidateUsername = candidate.parsed.username
  return (
    Boolean(candidateUsername) === snapshot.hasUsernameField &&
    (candidateUsername?.name ?? '') === snapshot.usernameAttrName &&
    passwordFieldDescriptorOf(candidate) === snapshot.passwordDescriptor
  )
}

export function matchesWatchedForm(
  scanner: BrowserPasswordFormScanner,
  candidate: ScannedPasswordForm,
  snapshot: WatchedFormSnapshot
): boolean {
  const candidateSummary = scanner.summaryOf(candidate)
  return (
    isSameBrowserPasswordForm(candidateSummary, snapshot.summary, {
      matchSignature: snapshot.isFormRoot,
      matchUnnamed: false
    }) || isSameRemountedUnnamedOrGeneratedIdForm(candidate, candidateSummary, snapshot)
  )
}

function rootHasPotentialPasswordForm(
  root: Document | ShadowRoot,
  submittedAction: string | null
): boolean {
  for (const input of root.querySelectorAll('input[type="password"]')) {
    if (isRenderedElement(input)) {
      return true
    }
  }
  if (submittedAction !== null) {
    for (const form of root.querySelectorAll<HTMLFormElement>('form[action]')) {
      if (actionOf(form) === submittedAction) {
        return true
      }
    }
  }
  return false
}

export function hasMatchingVisiblePasswordForm(
  scanner: BrowserPasswordFormScanner,
  snapshot: WatchedFormSnapshot
): boolean {
  const submittedAction = snapshot.summary.action
  const hasCandidate =
    rootHasPotentialPasswordForm(document, submittedAction) ||
    scanner
      .activeShadowRoots()
      .some((root) => rootHasPotentialPasswordForm(root, submittedAction)) ||
    scanner.hasVisibleToggledPassword()
  if (!hasCandidate) {
    return false
  }
  return scanner
    .scan()
    .some(
      (candidate) =>
        hasVisibleCredentialField(candidate) && matchesWatchedForm(scanner, candidate, snapshot)
    )
}
