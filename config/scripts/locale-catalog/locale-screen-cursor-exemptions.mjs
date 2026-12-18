// Distinguishes the on-screen cursor (カーソル) from the "Cursor" product so the brand
// revert in the translation policy doesn't force terminal/theme cursor settings back to Latin.

// These labels always mean the screen cursor, never the Cursor product.
// Lowercase: the English moves between title case and sentence case.
const SCREEN_CURSOR_ENVALUES = new Set([
  'cursor text',
  'cursor color',
  'cursor opacity',
  'cursor shape',
  'cursor blink',
  'cursor style',
  'blinking cursor',
  'terminal cursor'
])

// Bare "Cursor" is ambiguous; these keys are the terminal/theme cursor settings (screen cursor).
const SCREEN_CURSOR_KEYS = new Set([
  'auto.components.settings.TerminalWindowSection.c9e1fdf42f',
  'auto.components.onboarding.ThemeStep.ab2a583a97'
])

export function isScreenCursorContext(brand, enValue, key) {
  if (brand !== 'Cursor') {
    return false
  }
  return SCREEN_CURSOR_ENVALUES.has(enValue.toLowerCase()) || SCREEN_CURSOR_KEYS.has(key)
}
