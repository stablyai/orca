// Chromium's accessibility value for a filled password input is one bullet per character, so an
// agent-browser snapshot line such as `textbox "Password" [ref=e2]: •••••••••` tells the agent the
// password's length. Every filled password field is shown with the same fixed mask instead: it
// still says "filled", never how long.
export const PASSWORD_VALUE_MASK = '•'.repeat(8)

// A textbox line whose whole value is bullets. Only password inputs get that value from Chromium;
// a plain textbox whose text is literally all bullets is normalized too, which hides nothing real.
const TEXTBOX_BULLET_VALUE = /^(.*\btextbox\b.*?: )•+([ \t]*)$/gm

function maskText(text: string): string {
  return text.includes('•')
    ? text.replace(TEXTBOX_BULLET_VALUE, `$1${PASSWORD_VALUE_MASK}$2`)
    : text
}

/** Returns `value` with every password-length bullet run in its strings replaced by the mask. */
export function maskPasswordValueLengths(value: unknown): unknown {
  if (typeof value === 'string') {
    return maskText(value)
  }
  if (Array.isArray(value)) {
    return value.map(maskPasswordValueLengths)
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, maskPasswordValueLengths(entry)])
    )
  }
  return value
}
