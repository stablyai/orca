import { describe, expect, it } from 'vitest'
import {
  PINNED_NODE_GLIBC_FLOOR,
  RISCV64_NODE_GLIBC_FLOOR,
  isGlibcBelow,
  pinnedNodeGlibcFloor,
  pinnedRuntimeTargetForHost
} from './pinned-runtime-host-target'

describe('pinnedRuntimeTargetForHost', () => {
  it("refuses a riscv64 host under the unofficial runtime's own 2.38 floor before any download", () => {
    expect(pinnedNodeGlibcFloor('linux-riscv64-glibc')).toEqual(RISCV64_NODE_GLIBC_FLOOR)
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-riscv64-glibc', glibc: { major: 2, minor: 36 } })
    ).toBeNull()
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-riscv64-glibc', glibc: { major: 2, minor: 38 } })
    ).toBe('linux-riscv64-glibc')
    expect(pinnedRuntimeTargetForHost({ target: 'linux-riscv64-glibc', glibc: null })).toBe(
      'linux-riscv64-glibc'
    )
  })

  it('keeps the common 2.28 floor and the compat selection for x64', () => {
    expect(pinnedNodeGlibcFloor('linux-x64-glibc')).toEqual(PINNED_NODE_GLIBC_FLOOR)
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-x64-glibc', glibc: { major: 2, minor: 28 } })
    ).toBe('linux-x64-glibc')
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-x64-glibc', glibc: { major: 2, minor: 20 } })
    ).toBe('linux-x64-glibc217')
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-x64-glibc', glibc: { major: 2, minor: 16 } })
    ).toBeNull()
    // arm64 has no compat runtime: under the common floor nothing serves the host.
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-arm64-glibc', glibc: { major: 2, minor: 27 } })
    ).toBeNull()
    expect(
      pinnedRuntimeTargetForHost({ target: 'linux-arm64-glibc', glibc: { major: 2, minor: 28 } })
    ).toBe('linux-arm64-glibc')
    expect(isGlibcBelow({ major: 2, minor: 37 }, RISCV64_NODE_GLIBC_FLOOR)).toBe(true)
  })
})
