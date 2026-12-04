import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'

// oxlint-disable-next-line no-control-regex -- Stripping control characters is the point.
const CONTROLS_EXCEPT_TAB_AND_LINE_FEED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g

export function cleanFeishuText(value: string): string {
  return stripAnsiEscapeSequences(value)
    .replace(/\r\n?/g, '\n')
    .replace(CONTROLS_EXCEPT_TAB_AND_LINE_FEED, '')
    .replace(BIDI_CONTROLS, '')
}
