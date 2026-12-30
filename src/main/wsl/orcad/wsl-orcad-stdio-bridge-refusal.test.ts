import { connect } from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { ORCAD_STDIO_BRIDGE_REFUSED } from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-script'
import { listenWslOrcadStdioBridge } from './wsl-orcad-stdio-bridge'

vi.mock('../filesystem/wsl-unc-access-gate', async (original) => ({
  ...(await original<object>()),
  assertWslUncPathRunning: async () => {}
}))

it('reports a refused bridge with the time it was opened', async () => {
  const duplex = new Duplex({
    emitClose: false,
    read() {},
    write: (_chunk, _encoding, done) => done()
  })
  const extras = { stderr: new PassThrough(), close: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge uses only the stream, `stderr`, `close` and the exit/close events.
  const channel = Object.assign(duplex, extras) as unknown as RemoteCommandChannel
  const openChannel = vi.fn(async () => channel)
  const onRefused = vi.fn()
  const forward = await listenWslOrcadStdioBridge(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every dependency that would use the transport is faked below.
    {} as OrcadHostTransport,
    {
      environmentId: 'env',
      distro: 'Ubuntu',
      remotePort: 1,
      localPort: 0,
      label: 'test',
      onRefused
    },
    {
      resolveBridge: async () => ({ command: '', mode: 'raw', wrapCommand: true }),
      checkBridge: async () => undefined,
      controlSocketExists: async () => false,
      openChannel
    }
  )
  const socket = connect(forward.entry.localPort, '127.0.0.1')
  socket.on('error', () => {})
  await vi.waitFor(() => expect(openChannel).toHaveBeenCalledOnce())
  // The guest answers later: a stop in between must count as after the opening.
  await new Promise((resolve) => setImmediate(resolve))
  const answeredAt = performance.now()
  channel.push(`${ORCAD_STDIO_BRIDGE_REFUSED}\n`)
  await vi.waitFor(() => expect(onRefused).toHaveBeenCalledOnce())
  expect(onRefused.mock.calls[0]?.[0]).toBeLessThan(answeredAt)
  socket.destroy()
  await forward.close()
})
