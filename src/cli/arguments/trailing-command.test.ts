import { describe, expect, it } from 'vitest'
import { splitTrailingCommand, trailingCommand } from './trailing-command'

describe('splitTrailingCommand', () => {
  it("keeps the program's own flags out of Orca's", () => {
    expect(
      splitTrailingCommand(['keys', 'run', '--key', 'A', '--', 'python3', '--json', '-c', 'x'])
    ).toEqual(['keys', 'run', '--key', 'A'])
    expect(trailingCommand()).toEqual(['python3', '--json', '-c', 'x'])
  })

  it('splits at the first `--` only, and reports no command without one', () => {
    splitTrailingCommand(['keys', 'run', '--', 'sh', '--', 'x'])
    expect(trailingCommand()).toEqual(['sh', '--', 'x'])
    expect(splitTrailingCommand(['keys', 'list', '--json'])).toEqual(['keys', 'list', '--json'])
    expect(trailingCommand()).toBeNull()
  })
})
