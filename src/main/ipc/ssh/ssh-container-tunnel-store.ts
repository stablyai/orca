import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SshContainerRequest } from '../../../shared/remote-runtime/ssh/ssh-container-types'
import { containerExec } from './ssh-container-commands'

function recordPath(root: string, endpoint: string, key: string) {
  const digest = createHash('sha256')
    .update(JSON.stringify([endpoint, key]))
    .digest('hex')
  return join(root, 'ssh-container-tunnels', `${digest}.json`)
}

export async function saveContainerTunnel(
  root: string,
  request: SshContainerRequest,
  endpoint: string,
  key: string
) {
  const { targetId, runtime, id, user } = request
  await mkdir(join(root, 'ssh-container-tunnels'), { recursive: true, mode: 0o700 })
  await writeFile(
    recordPath(root, endpoint, key),
    JSON.stringify({ targetId, runtime, id, user }),
    { mode: 0o600 }
  )
}

type TunnelHost = {
  preferredEndpointId?: string | null
  endpoints: readonly { id: string; endpoint: string; publicKeyB64?: string | null }[]
}
export async function loadContainerTunnels(
  root: string,
  targetId: string,
  hosts: readonly TunnelHost[]
) {
  const saved: { request: SshContainerRequest; port: number }[] = []
  for (const host of hosts) {
    for (const { endpoint, publicKeyB64, id } of host.endpoints) {
      if (
        id !== host.preferredEndpointId ||
        !publicKeyB64 ||
        !endpoint.startsWith('ws://127.0.0.1:')
      ) {
        continue
      }
      try {
        const port = Number(new URL(endpoint).port)
        if (port < 1024) {
          continue
        }
        const record = JSON.parse(await readFile(recordPath(root, endpoint, publicKeyB64), 'utf8'))
        if (record.targetId !== targetId) {
          continue
        }
        const request = { ...record, path: '/', install: false }
        containerExec(request, 'true')
        saved.push({ request, port })
      } catch {
        continue
      }
    }
  }
  return saved
}
