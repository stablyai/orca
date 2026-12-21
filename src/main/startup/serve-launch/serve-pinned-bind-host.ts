import { resolveQuiboRuntimeBindHost } from '../../../shared/quibo/runtime-bind-host'
import { WS_BIND_HOST_LOOPBACK } from '../../runtime/rpc/server/runtime-rpc-pairing-types'
import type { ServeOptions } from './serve-options'

/** Undefined keeps the runtime's own choice: all interfaces for serve, loopback until pairing for the desktop. */
export async function resolveServePinnedBindHost(input: {
  orcadSidecar: boolean
  userDataPath?: string
  serveOptions: Pick<ServeOptions, 'bind'> | null | undefined
}): Promise<string | undefined> {
  // orcad reaches its browser sidecar only over the Unix socket / named pipe; keep its WS off the network (#31895).
  if (input.orcadSidecar) {
    return WS_BIND_HOST_LOOPBACK
  }
  return input.serveOptions?.bind ?? resolveQuiboRuntimeBindHost(process.env, input.userDataPath)
}
