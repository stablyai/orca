import { describe, expect, it } from 'vitest'
import { describeFileExplorerReadError } from './file-explorer-read-error'

const ipc = (message: string) =>
  new Error(`Error invoking remote method 'fs:readDir': Error: ${message}`)

describe('describeFileExplorerReadError', () => {
  it('gives an uninstalled distro its next steps instead of "not running"', () => {
    const text = describeFileExplorerReadError(ipc("WSL distro 'Ubuntu' is not installed."))
    expect(text).toContain('Ubuntu is not installed in WSL.')
    expect(text).toContain('reinstall or import it, or remove the project from Quibo')
    expect(text).not.toContain('not running')
  })

  it('keeps the not-running copy for a stopped distro', () => {
    const stopped =
      "WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."
    expect(describeFileExplorerReadError(ipc(stopped))).toBe(stopped)
  })
})
