import { describe, expect, it } from 'vitest'
import { isRegenerablePath } from './regenerable-local-paths'

describe('isRegenerablePath with repository orca.yaml patterns', () => {
  it('matches custom directory names and path globs without matching non-cache files', () => {
    const patterns = ['.turbo', 'packages/*/dist', 'coverage/**', '*.tmp']

    expect(isRegenerablePath('packages/web/dist/', patterns)).toBe(true)
    expect(isRegenerablePath('packages/web/dist/bundle.js', patterns)).toBe(true)
    expect(isRegenerablePath('coverage/lcov/report.html', patterns)).toBe(true)
    expect(isRegenerablePath('notes.tmp', patterns)).toBe(true)

    expect(isRegenerablePath('.env', patterns)).toBe(false)
    expect(isRegenerablePath('.env.local', patterns)).toBe(false)
    expect(isRegenerablePath('packages/web/src/index.ts', patterns)).toBe(false)
  })

  it('evaluates repeated wildcard globs linearly without ReDoS', () => {
    const start = performance.now()
    expect(isRegenerablePath('aaaaaaaaaaaaaaaaaaaaaaaaaaac', ['a*a*a*a*a*a*b'])).toBe(false)
    expect(performance.now() - start).toBeLessThan(50)
  })
})
