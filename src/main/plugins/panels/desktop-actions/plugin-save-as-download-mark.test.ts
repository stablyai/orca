import { expect, it } from 'vitest'
import { markPluginSavedFileAsDownloaded } from './plugin-save-as-download-mark'

const exit = (code: number | null) => async () => ({
  code,
  signal: null,
  stdout: '',
  stderr: '',
  timedOut: code === null
})
const deps = { now: () => 0, writeFile: async () => undefined, runProcess: exit(0) }
const noStreams = async (): Promise<void> => {
  throw new Error('no alternate data streams')
}

it.each([
  ['macOS, marked', { ...deps, platform: 'darwin' as const }, true],
  ['macOS, xattr failed', { ...deps, platform: 'darwin' as const, runProcess: exit(1) }, false],
  ['macOS, xattr hung', { ...deps, platform: 'darwin' as const, runProcess: exit(null) }, false],
  ['Windows, marked', { ...deps, platform: 'win32' as const }, true],
  ['Windows, no streams', { ...deps, platform: 'win32' as const, writeFile: noStreams }, false],
  ['Linux, which has no mark', { ...deps, platform: 'linux' as const, runProcess: exit(1) }, true]
])('reports whether the file carries its mark: %s', async (_case, os, marked) => {
  await expect(markPluginSavedFileAsDownloaded('/copy.pdf', os)).resolves.toBe(marked)
})
