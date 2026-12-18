import { expect, it } from 'vitest'
import { DetachKeyScanner } from './terminal-attach-detach-keys'

it('detaches on Ctrl-\\ then q in any encoding and forwards everything else unchanged', () => {
  const split = new DetachKeyScanner()
  expect(split.scan('ls\u001c')).toEqual({ forward: 'ls', detach: false })
  expect(split.scan('q')).toEqual({ forward: '', detach: true })

  const kitty = new DetachKeyScanner()
  expect(kitty.scan('a\u001b[92;5uq')).toEqual({ forward: 'a', detach: true })
  expect(new DetachKeyScanner().scan('\u001b[27;5;92~q').detach).toBe(true)

  const literal = new DetachKeyScanner()
  expect(literal.scan('\u001c\u001cq')).toEqual({ forward: '\u001cq', detach: false })
  expect(literal.scan('\u001cx\u001b[A')).toEqual({ forward: '\u001cx\u001b[A', detach: false })
})
