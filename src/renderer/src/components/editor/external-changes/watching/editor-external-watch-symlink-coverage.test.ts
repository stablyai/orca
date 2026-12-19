import { describe, expect, it } from 'vitest'
import { isCoveredByRecursiveWatch } from './editor-external-watch-symlink-coverage'

describe('isCoveredByRecursiveWatch', () => {
  it('matches the watcher filter: exact folder names, on Windows too', () => {
    expect(isCoveredByRecursiveWatch('/repo/src/app.ts', '/repo')).toBe(true)
    expect(isCoveredByRecursiveWatch('/repo/pkg/node_modules/a/index.js', '/repo')).toBe(false)
    expect(isCoveredByRecursiveWatch('/elsewhere/notes.md', '/repo')).toBe(false)
    expect(isCoveredByRecursiveWatch('C:\\repo\\build\\out.log', 'C:\\repo')).toBe(false)
    // The watcher reports `Build`, so a second watch would reconcile every change twice.
    expect(isCoveredByRecursiveWatch('C:\\repo\\Build\\out.log', 'C:\\repo')).toBe(true)
  })
})
