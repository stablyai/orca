import { expect, it } from 'vitest'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { ShownImageEscape } from './shown-image-escape'

const REPORT = '\x1b]9999;{"state":"working"}\x07'

/** What the terminal gets when an image that the pane asked for ends after `cut` characters of `output`. */
function written(output: string, cut: number, appSawTheStart: boolean): string {
  const escape = new ShownImageEscape()
  const processor = createPtyOutputProcessor({})
  let result = escape.noteAnswerPainted(output.slice(0, cut), cut)
  let seq = appSawTheStart ? 0 : cut
  for (const block of appSawTheStart
    ? [output.slice(0, cut), output.slice(cut)]
    : [output.slice(cut)]) {
    seq += block.length
    processor.processData(
      block,
      {
        onData: (data, meta) => {
          if (seq > cut) {
            result += escape.continueWith(data, meta ?? {}) + data
          }
        }
      },
      undefined,
      { seq, rawLength: block.length }
    )
  }
  return result
}

// The terminal would swallow the text after a report whose end the app took out.
it.each([1, 2, 5, 12, REPORT.length - 1])(
  'shows the text after a status report that an image ends inside at %i',
  (cut) => {
    expect(written(`${REPORT}text`, cut, true)).toBe('text')
  }
)

it.each([
  ['a status report whose start the app never saw', `${REPORT}text`, 12, false],
  ['one with another report behind it', `${REPORT}text${REPORT}`, 12, false],
  ['a query with a report behind it', `\x1b[ctext${REPORT}`, 1, false],
  ['a color', '\x1b[31mtext', 3, true],
  ['a color, right after its first character', '\x1b[31mtext', 1, false],
  ['a clipboard write that starts like a report', '\x1b]99;x\x07text', 4, true]
])('leaves the terminal inside %s that an image ends in', (_what, output, cut, sawStart) => {
  expect(written(output, cut, sawStart)).toBe(output.replace(/text.*/, 'text'))
})
