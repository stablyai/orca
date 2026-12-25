import type { BrowserPasswordFormSummary } from '../../../shared/browser/passwords/browser-passwords-types'
import {
  isSameBrowserPasswordForm,
  isSamePasswordFormKind
} from '../../../shared/browser/passwords/browser-password-same-form'
import {
  actionOf,
  fieldRoleOf,
  formRootOf,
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

// Matches React 18/19 useId() tokens (:r0:, :ra:, _r_a_, :R1H1:) and numeric counter runs (mui-1).
const GENERATED_ID_TOKEN =
  /(?:^|(?<=[:-])):[rR][a-zA-Z0-9]+:|(?:^|(?<=[:_-]))_[rR]_[a-zA-Z0-9]+_|\d+/g

function isSameGeneratedIdFamily(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  const normA = a.replace(GENERATED_ID_TOKEN, '#')
  const normB = b.replace(GENERATED_ID_TOKEN, '#')
  return normA !== a && normB !== b && normA === normB
}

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

export function isWatchedFieldEdit(
  scanner: BrowserPasswordFormScanner,
  input: HTMLInputElement,
  snapshot: WatchedFormSnapshot
): boolean {
  if (snapshot.fields.some((field) => field.deref() === input)) {
    return true
  }
  const original = snapshot.root.deref()
  const root = formRootOf(input)
  const active = (ref: WeakRef<HTMLInputElement>): boolean => {
    const field = ref.deref()
    return Boolean(field?.isConnected && !field.disabled && isRenderedElement(field))
  }
  if (root === original ? snapshot.fields.every(active) : snapshot.fields.some(active)) {
    return false
  }
  // Confirm the field belongs to a credential form before retracting a login on a remount.
  if (root !== original || !snapshot.isFormRoot) {
    const name = input.name || input.id
    const { usernameFieldName, passwordFieldName } = snapshot.summary
    if (
      root instanceof HTMLFormElement !== snapshot.isFormRoot ||
      !name ||
      (name !== passwordFieldName && name !== usernameFieldName)
    ) {
      return false
    }
  }
  const form = scanner.scanFormOf(input, {
    replacementUsername: snapshot.hasUsernameField ? snapshot.usernameAttrName : null
  })
  return (
    form !== null &&
    hasVisibleCredentialField(form) &&
    fieldRoleOf(form, input) !== null &&
    isSamePasswordFormKind(form.parsed.kind, snapshot.summary.kind) &&
    matchesWatchedForm(scanner, form, snapshot)
  )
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
  // Distinct static IDs (e.g. login-password1 vs webhook-secret2) stay distinct; allow only
  // equal IDs or regenerated IDs sharing the same template (e.g. :ra:-password -> :rb:-password).
  if (!isSameGeneratedIdFamily(snapshot.passwordId, candidatePassword.id)) {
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
