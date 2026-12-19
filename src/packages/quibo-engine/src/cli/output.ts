// Titles and comments come from agents and other people, so they must not drive the terminal.
const CONTROL = /(?![\n\t])[\p{Cc}\p{Bidi_Control}]/gu

export function printable(text: string): string {
  return text.replace(CONTROL, '')
}

export function print(...columns: unknown[]): void {
  console.log(printable(columns.join('  ')))
}
