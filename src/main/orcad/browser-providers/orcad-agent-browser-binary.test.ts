import { basename, dirname } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as workerPaths from '../../worker-threads/worker-thread-entry-path'
import { resolveOrcadAgentBrowserBinary } from './orcad-agent-browser-binary'

it('accepts an explicit executable outside a packaged slot without searching relative paths', () => {
  const root = vi.spyOn(workerPaths, 'resolveDevCheckoutRoot').mockReturnValue(null)
  const entry = vi.spyOn(workerPaths, 'resolveEntryScriptDir').mockReturnValue(__dirname)
  try {
    expect(resolveOrcadAgentBrowserBinary(basename(process.execPath))).toBeNull()
    expect(resolveOrcadAgentBrowserBinary(dirname(process.execPath))).toBeNull()
    expect(resolveOrcadAgentBrowserBinary(process.execPath)).toBe(process.execPath)
  } finally {
    entry.mockRestore()
    root.mockRestore()
  }
})
