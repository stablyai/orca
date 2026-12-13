import { beforeEach, describe, expect, it, vi } from 'vitest'

const { realpathMock } = vi.hoisted(() => ({ realpathMock: vi.fn() }))

vi.mock('node:fs/promises', () => ({ realpath: realpathMock }))

import { findProjectAtSameRealPath } from './project-realpath-identity'

describe('findProjectAtSameRealPath', () => {
  beforeEach(() => {
    realpathMock.mockReset()
    realpathMock.mockImplementation(async (path: string) => path)
  })

  it('does not touch WSL UNC projects when adding a Windows project', async () => {
    const bridge = { path: '\\\\wsl.localhost\\Stopped\\home\\me\\proj' }
    const other = { path: 'C:\\code\\other' }

    await expect(findProjectAtSameRealPath([bridge, other], 'C:\\code\\new')).resolves.toBeNull()

    expect(realpathMock).not.toHaveBeenCalledWith(bridge.path)
    expect(realpathMock).toHaveBeenCalledWith(other.path)
  })

  it('does not touch UNC projects of other distros when adding a WSL UNC project', async () => {
    const otherDistro = { path: '\\\\wsl$\\Stopped\\home\\me\\proj' }
    const sameDistro = { path: '\\\\wsl.localhost\\ubuntu\\home\\me\\alias' }
    realpathMock.mockImplementation(async (path: string) =>
      path === sameDistro.path ? '\\\\wsl.localhost\\Ubuntu\\home\\me\\real' : path
    )

    await expect(
      findProjectAtSameRealPath(
        [otherDistro, sameDistro],
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\real'
      )
    ).resolves.toBe(sameDistro)

    expect(realpathMock).not.toHaveBeenCalledWith(otherDistro.path)
  })

  it('still matches a Windows alias that resolves to an existing Windows project', async () => {
    const existing = { path: 'C:\\code\\real' }
    realpathMock.mockImplementation(async (path: string) =>
      path === 'C:\\links\\alias' ? 'C:\\code\\real' : path
    )

    await expect(findProjectAtSameRealPath([existing], 'C:\\links\\alias')).resolves.toBe(existing)
  })
})
