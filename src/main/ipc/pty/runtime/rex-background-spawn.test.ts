import { describe, expect, it } from 'vitest'
import { RexPtyProvider } from '../../../providers/rex-pty/rex-pty-provider'
import { RexSessionStore } from '../../../providers/rex-pty/rex-session-store'
import { validateRexFreshLaunch } from '../../../providers/rex-pty/rex-fresh-validation'
import { setRexPtyProvider } from '../provider/registry'
import { buildRuntimePtySpawnOptions } from './spawn-options'
import { prepareRuntimePtySpawn } from './spawn-preflight'
import { makeRuntimePtySpawnTestDeps } from './spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from './spawn-state'

describe('background runtime PTY launch', () => {
  it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
    'preserves standard WSL holds without passing the WSL flag to Rex',
    async () => {
      const deps = makeRuntimePtySpawnTestDeps()
      const standard = createRuntimePtySpawnState(deps, { cols: 80, rows: 24 })
      await buildRuntimePtySpawnOptions(standard)
      expect(standard.spawnOptions.wslBackgroundStart).toBe(true)

      const provider = new RexPtyProvider(
        '/unused/socket',
        new RexSessionStore('/unused/records'),
        async () => {
          throw new Error('unexpected snapshot decode')
        }
      )
      setRexPtyProvider(provider, () => true)
      try {
        const rex = createRuntimePtySpawnState(deps, { cols: 80, rows: 24 })
        await prepareRuntimePtySpawn(rex)
        expect(rex.provider).toBe(provider)
        await buildRuntimePtySpawnOptions(rex)
        expect(() => validateRexFreshLaunch(rex.spawnOptions)).not.toThrow()
      } finally {
        setRexPtyProvider(undefined)
      }
    }
  )
})
