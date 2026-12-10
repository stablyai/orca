import { describe, expect, it } from 'vitest'
import { parseTomlStringValue } from './config-toml-line-scan'

describe('parseTomlStringValue multiline closers', () => {
  it('keeps up to two content quotes before the closer and rejects longer runs', () => {
    expect(parseTomlStringValue(`'''sh -c 'echo hi'''',`, 0)).toEqual({
      value: "sh -c 'echo hi'",
      start: 0,
      end: 21
    })
    expect(parseTomlStringValue(`"""say \\"hi"""""]`, 0)).toEqual({
      value: 'say "hi""',
      start: 0,
      end: 16
    })
    expect(parseTomlStringValue(`'''x''''''`, 0)).toBeNull()
  })
})
