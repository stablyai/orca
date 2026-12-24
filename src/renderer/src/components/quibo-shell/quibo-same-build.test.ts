import { describe, expect, it } from 'vitest'
import type { RemoteServerUpdateEntry } from '../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { withSameBuildsCurrent } from './quibo-same-build'

const COMMIT = 'b5b03cb6fc2ea6b0a8b4187e452d781ee96833dd'
const LOCAL = '1.4.214-local.1798067090877.b5b03cb6fc2e'

const entry = (changes: Partial<RemoteServerUpdateEntry>): RemoteServerUpdateEntry => ({
  environmentId: 'server',
  name: 'Server',
  phase: 'manual',
  currentVersion: LOCAL,
  clientVersion: '1.4.214',
  targetVersion: '1.4.214',
  progress: null,
  runtimeId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  support: null,
  error: null,
  ...changes
})
const corrected = (changes: Partial<RemoteServerUpdateEntry>, commit = COMMIT) =>
  withSameBuildsCurrent(new Map([['server', entry(changes)]]), commit).get('server')

describe('withSameBuildsCurrent', () => {
  it('takes a server on the same commit for current, whatever its version text', () => {
    const current = { phase: 'current', clientVersion: LOCAL, targetVersion: LOCAL }
    expect(corrected({})).toMatchObject(current)
    expect(corrected({ phase: 'available' })).toMatchObject(current)
    // Two builds of one commit, made at different times.
    const later = '1.4.214-local.1798099999999.b5b03cb6fc2e'
    expect(corrected({ clientVersion: later, targetVersion: later })).toMatchObject(current)
    // A Mac build knows only the first 12 characters of its commit.
    expect(corrected({}, 'b5b03cb6fc2e')).toMatchObject(current)
  })

  it('still asks for an update when the server may run other code', () => {
    const untouched = (changes: Partial<RemoteServerUpdateEntry>, commit?: string) =>
      expect(corrected(changes, commit)).toEqual(entry(changes))
    untouched({}, 'fc8e80e94dc0a6b0a8b4187e452d781ee96833dd')
    untouched({}, '')
    untouched({ currentVersion: '1.4.213' })
    untouched({ currentVersion: null })
    // An update the server found itself, and one that is under way.
    untouched({ phase: 'available', targetVersion: '1.4.215' })
    untouched({ phase: 'restarting' })
  })

  it('returns the same map when nothing changes, so the store is not written again', () => {
    const once = withSameBuildsCurrent(new Map([['server', entry({})]]), COMMIT)
    expect(withSameBuildsCurrent(once, COMMIT)).toBe(once)
  })
})
