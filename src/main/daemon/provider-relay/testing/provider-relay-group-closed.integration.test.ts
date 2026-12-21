// @orca-isolated-worker -- prepareProviderRelayDirectory sets a process-wide ownership journal dir.
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { keptProviderRelayOutstanding } from '../../../provider-relay/provider-relay-agent-capabilities'
import { prepareProviderRelayDirectory } from '../provider-relay-directory'
import { ProviderRelayHost } from '../provider-relay-host'

const OWNER_SOURCE = resolve(__dirname, '../../../../../native/provider-exec/provider-exec.c')
/** Stands in for an agent: it runs until its stdin ends, as a relayed agent's close asks. */
const AGENT = `process.stdin.resume(); process.stdin.on('end', () => process.exit(0))`
const CHAT = 'chat-group-closed'

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'a relay closed while its descendant snapshot cannot be read',
  () => {
    let dir = ''
    let host: ProviderRelayHost | undefined

    afterEach(async () => {
      await host?.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    /** The daemon's own host, owner binary and reaper; only the snapshot read is made to fail. */
    async function closeRelayWithUnreadableSnapshot(): Promise<ProviderRelayHost> {
      dir = await mkdtemp(join(tmpdir(), 'relay-group-closed-'))
      const owner = join(dir, 'orca-provider-exec')
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [
        '-std=c11',
        '-O2',
        '-pthread',
        OWNER_SOURCE,
        '-o',
        owner
      ])
      host = new ProviderRelayHost({
        runtimeDir: dir,
        appVersion: null,
        entryPath: null,
        acceptsWork: () => true,
        onLiveCountChanged: () => {},
        log: () => {},
        prepareDirectory: async (runtimeDir) => {
          const prepared = await prepareProviderRelayDirectory(runtimeDir)
          return {
            ...prepared,
            reaper: (child, deps) =>
              prepared.reaper(child, { ...deps, captureDescendants: async () => null })
          }
        }
      })
      const spawned = await host.spawn(
        {
          command: process.execPath,
          args: ['-e', AGENT],
          cwd: dir,
          env: {},
          ownerExecutable: owner
        },
        CHAT,
        undefined,
        'claude'
      )
      if (!('relayId' in spawned)) {
        throw new Error(`relay did not start: ${JSON.stringify(spawned)}`)
      }
      return host
    }

    // The suite compiles the native owner and waits for its real stop ladder.
    it('settles once the owner proved the agent’s process group gone', async () => {
      const relays = await closeRelayWithUnreadableSnapshot()
      const [{ relayId }] = relays.list(undefined, [CHAT]).relays

      const closed = await relays.close(relayId, undefined)

      // Before: `closed` was false and the relay stayed listed as `treeCloseUnproven` until the
      // daemon restarted, since no later close could read a snapshot of an agent already gone.
      const listed = relays.list(undefined, [CHAT]).relays
      expect(listed.some(keptProviderRelayOutstanding)).toBe(false)
      expect(closed).toBe(true)
      expect(listed).toEqual([])
      expect(relays.idle()).toBe(true)
    }, 30_000)
  }
)
