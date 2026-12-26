/**
 * How an agent login submits the form it filled: which control to press, and when not to submit at
 * all because the page's own rules say no.
 */
import {
  isRenderedElement,
  type BrowserPasswordFormRoot,
  type ScannedPasswordForm
} from './browser-password-form-scan'

const LOOSE_CONTROL_SELECTOR = 'button, input[type="button"], [role="button"]'
const SUBMIT_WORDS_PATTERN = /sign.?in|log.?in|login|continue|next|submit/i
/**
 * A control that does something else: "Forgot password", "Create account", "Sign in with a passkey",
 * "Sign in with Google" or SSO, which leave the password Orca filled unsent.
 */
const OTHER_PURPOSE_PATTERN =
  /\b(?:forgot|reset|create|sign.?up|register|cancel|back|show|hide|sso)\b|passkey|security.?key|single.?sign.?on|\b(?:with|via|using) (?:google|apple|facebook|microsoft|github|gitlab|twitter|linkedin|amazon|okta)\b/i
const CONTROL_TEXT_LIMIT = 200

/**
 * Why not `.disabled` alone: that is the element's own attribute, and a disabled fieldset disables
 * every control in it too, except the ones in its first legend.
 */
export function isDisabledControl(control: Element): boolean {
  if (control.hasAttribute('disabled')) {
    return true
  }
  for (
    let fieldset = control.closest('fieldset[disabled]');
    fieldset;
    fieldset = fieldset.parentElement?.closest('fieldset[disabled]') ?? null
  ) {
    const legend = Array.from(fieldset.children).find((child) => child instanceof HTMLLegendElement)
    if (!legend?.contains(control)) {
      return true
    }
  }
  return false
}

function controlTextOf(control: HTMLElement): string {
  const value = control instanceof HTMLInputElement ? control.value : ''
  return `${control.textContent ?? ''} ${value} ${control.getAttribute('aria-label') ?? ''}`.slice(
    0,
    CONTROL_TEXT_LIMIT
  )
}

/** By the resolved `type`, so a `type=""` or misspelt button, which HTML submits with, counts too. */
function isSubmitButton(control: Element): boolean {
  if (control instanceof HTMLButtonElement) {
    return control.type === 'submit'
  }
  return (
    control instanceof HTMLInputElement && (control.type === 'submit' || control.type === 'image')
  )
}

/**
 * The controls a form owns, in page order. Why by owner: a `form="login"` button outside the form
 * submits it, and a button inside it that names another form submits that one instead.
 */
function controlsOf(root: BrowserPasswordFormRoot, selector: string): HTMLElement[] {
  if (!(root instanceof HTMLFormElement)) {
    return Array.from(root.querySelectorAll<HTMLElement>(selector))
  }
  const tree = root.getRootNode()
  // A detached form has no page around it: what it holds is all it owns.
  const scope = tree instanceof ShadowRoot ? tree : root.isConnected ? root.ownerDocument : root
  return Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter((control) =>
    control instanceof HTMLButtonElement || control instanceof HTMLInputElement
      ? control.form === root
      : root.contains(control)
  )
}

function submitControlOf(
  root: BrowserPasswordFormRoot,
  submitButtons: readonly HTMLElement[]
): HTMLElement | null {
  const usable = (control: HTMLElement): boolean =>
    isRenderedElement(control) && !isDisabledControl(control)
  const namesSignIn = (control: HTMLElement): boolean => {
    const text = controlTextOf(control)
    return SUBMIT_WORDS_PATTERN.test(text) && !OTHER_PURPOSE_PATTERN.test(text)
  }
  const strict = submitButtons.filter(usable)
  const loose = controlsOf(root, LOOSE_CONTROL_SELECTOR).filter(usable)
  // Why a lone unnamed submit button still counts: many sign-in buttons are only an arrow icon.
  const lone =
    strict.length === 1 && !OTHER_PURPOSE_PATTERN.test(controlTextOf(strict[0])) ? strict[0] : null
  return strict.find(namesSignIn) ?? loose.find(namesSignIn) ?? lone
}

/**
 * How Orca submits the form, or null when there is no way to, or the page's own rules say no.
 * Why the form methods come from the prototype: a field named `checkValidity` or `requestSubmit`
 * shadows the form's own member.
 */
export function agentSubmitActionOf(form: ScannedPasswordForm): (() => void) | null {
  const root = form.root
  const submitButtons = controlsOf(root, 'button, input').filter(isSubmitButton)
  const control = submitControlOf(root, submitButtons)
  const nativeSubmit = control === null || isSubmitButton(control)
  // Why: a native submit of an invalid form is swallowed by the browser, so nothing was sent.
  if (
    root instanceof HTMLFormElement &&
    nativeSubmit &&
    !root.hasAttribute('novalidate') &&
    !control?.hasAttribute('formnovalidate') &&
    !HTMLFormElement.prototype.checkValidity.call(root)
  ) {
    return null
  }
  if (control) {
    return () => control.click()
  }
  // Why only a form with no submit button at all: a button the page disabled or hid means "not
  // yet", and submitting the form around it would skip that rule.
  if (!(root instanceof HTMLFormElement) || submitButtons.length > 0) {
    return null
  }
  return () => HTMLFormElement.prototype.requestSubmit.call(root)
}
