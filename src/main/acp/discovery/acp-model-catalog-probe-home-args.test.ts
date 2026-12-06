import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { createAcpModelCatalogProbe } from './acp-model-catalog-probe'

const tempRoots: string[] = []

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('createAcpModelCatalogProbe account home arguments', () => {
  /** The argv of every listing session the probe starts. */
  const listingArgs = async (home: string): Promise<readonly string[][]> => {
    const root = await mkdtemp(join(tmpdir(), 'orca-acp-probe-home-args-'))
    tempRoots.push(root)
    const seen: string[][] = []
    const probe = createAcpModelCatalogProbe(HERMES_LAUNCH_SPEC, {
      dataDirectory: root,
      homePath: root,
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCommand: () => '/usr/bin/hermes',
      probeVersion: async () => ({ version: '0.23.1' }),
      // The session is never reached: the argv is what this reads.
      connectSession: (launch) => {
        seen.push([...launch.args])
        throw new Error('listing stopped once its argv was read')
      }
    })
    await expect(probe({ variable: 'HERMES_HOME', path: home }, {})).rejects.toThrow(
      'listing stopped once its argv was read'
    )
    return seen
  }

  // Hermes runs its root only when its own flags say so, so a listing on the root names it too.
  it('lists the store the account home pins, with the flags that home needs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-acp-probe-home-args-'))
    tempRoots.push(root)
    expect(await listingArgs(root)).toEqual([['acp', '-p', 'default']])
    // A pin inside profiles/ already names its store, and a flag there would re-home Hermes.
    expect(await listingArgs(join(root, 'profiles', 'work'))).toEqual([['acp']])
  })
})
