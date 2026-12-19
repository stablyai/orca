/** Wraps a host transport so each command or upload runs a check before it starts. */
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'

/**
 * Runs `check` before each command or upload through `transport` starts; `observe` sees each
 * command's channel. Delegates rather than spreads, so prototype methods (and dispose) survive.
 */
export function guardTransportCommands<T extends OrcadHostTransport>(
  transport: T,
  check: () => void | Promise<void>,
  observe: (channel: RemoteCommandChannel) => RemoteCommandChannel = (channel) => channel
): T {
  const guarded =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await check()
      return run.apply(transport, args)
    }
  const command =
    <A extends unknown[]>(run: (...args: A) => Promise<RemoteCommandChannel>) =>
    async (...args: A): Promise<RemoteCommandChannel> =>
      observe(await guarded(run)(...args))
  const overrides: PropertyDescriptorMap = {
    exec: { value: command(transport.exec) },
    writeFile: { value: guarded(transport.writeFile) },
    uploadDirectory: { value: guarded(transport.uploadDirectory) }
  }
  const { execWithClosedStdin } = transport
  if (execWithClosedStdin) {
    overrides.execWithClosedStdin = { value: command(execWithClosedStdin) }
  }
  return Object.create(transport, overrides)
}
