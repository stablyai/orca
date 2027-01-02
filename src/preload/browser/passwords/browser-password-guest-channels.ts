import type {
  BROWSER_PASSWORDS_GUEST_CHANNELS,
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS
} from '#shared/browser/passwords/browser-passwords-types'

// Literals avoid a runtime dependency on the full types module; `satisfies` pins them to the shared contract.
export const PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS = {
  pageForms: 'browserPasswords:guest:pageForms',
  typed: 'browserPasswords:guest:typed',
  navigationInput: 'browserPasswords:guest:navigationInput',
  submitted: 'browserPasswords:guest:submitted',
  retryNavigation: 'browserPasswords:guest:retryNavigation',
  formGone: 'browserPasswords:guest:formGone',
  formReturned: 'browserPasswords:guest:formReturned',
  fieldFocused: 'browserPasswords:guest:fieldFocused',
  fieldBlurred: 'browserPasswords:guest:fieldBlurred',
  usernamePicked: 'browserPasswords:guest:usernamePicked',
  fillResult: 'browserPasswords:guest:fillResult'
} as const satisfies typeof BROWSER_PASSWORDS_GUEST_CHANNELS

export const PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS = {
  enable: 'browserPasswords:toGuest:enable',
  fill: 'browserPasswords:toGuest:fill'
} as const satisfies typeof BROWSER_PASSWORDS_TO_GUEST_CHANNELS
