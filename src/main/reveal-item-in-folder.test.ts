import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { showItemInFolder, spawnProcess } = vi.hoisted(() => ({
  showItemInFolder: vi.fn<(fullPath: string) => void>(),
  spawnProcess: vi.fn()
}))

vi.mock('electron', () => ({
  shell: { showItemInFolder }
}))

vi.mock('@orca/process-host', () => ({
  spawnProcess
}))

import { revealItemInFolder } from './reveal-item-in-folder'

function createFakeChild() {
  const child = new EventEmitter() as EventEmitter & { unref: ReturnType<typeof vi.fn> }
  child.unref = vi.fn()
  return child
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('revealItemInFolder', () => {
  it('reveals the file and brings Finder to the foreground on macOS', () => {
    const child = createFakeChild()
    spawnProcess.mockReturnValue(child)

    revealItemInFolder('/Users/test/report.md', { platform: 'darwin' })

    expect(showItemInFolder).toHaveBeenCalledWith('/Users/test/report.md')
    expect(spawnProcess).toHaveBeenCalledWith({
      program: '/usr/bin/open',
      args: ['-a', 'Finder'],
      detached: true,
      stdio: 'ignore'
    })
    expect(child.unref).toHaveBeenCalledOnce()
  })

  it('does not spawn Finder on non-macOS platforms', () => {
    revealItemInFolder('/home/test/report.md', { platform: 'linux' })
    revealItemInFolder('C:\\Users\\test\\report.md', { platform: 'win32' })

    expect(showItemInFolder).toHaveBeenNthCalledWith(1, '/home/test/report.md')
    expect(showItemInFolder).toHaveBeenNthCalledWith(2, 'C:\\Users\\test\\report.md')
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('ignores Finder activation failures after revealing the file', () => {
    spawnProcess.mockImplementation(() => {
      throw new Error('ENOENT')
    })

    expect(() => revealItemInFolder('/Users/test/report.md', { platform: 'darwin' })).not.toThrow()
    expect(showItemInFolder).toHaveBeenCalledWith('/Users/test/report.md')
  })
})
