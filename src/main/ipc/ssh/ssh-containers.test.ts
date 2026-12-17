import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadContainerTunnels, saveContainerTunnel } from './ssh-container-tunnel-store'
import { expect, it } from 'vitest'
import { containerExec, parseSshContainerList } from './ssh-container-commands'

const id = 'a'.repeat(64)
const request = {
  targetId: 'host',
  runtime: 'docker' as const,
  id,
  path: "/a'b $(pwd)",
  user: '',
  install: false
}

it('keeps the working directory one literal argument and refuses container options', () => {
  expect(containerExec(request, 'pwd')).toBe(
    `'docker' 'exec' '-i' '--workdir' '/a'\\''b $(pwd)' '${id}' 'sh' '-c' 'pwd' 'orca'`
  )
  expect(() => containerExec({ ...request, id: '--privileged' }, 'pwd')).toThrow()
})

it('restores only a matching paired host key and SSH target after restart', async ({
  onTestFinished
}) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-ssh-test-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const endpoint = 'ws://127.0.0.1:42768/'
  const host = {
    preferredEndpointId: 'preferred',
    endpoints: [{ id: 'preferred', endpoint, publicKeyB64: 'original' }]
  }
  await saveContainerTunnel(root, { ...request, install: true }, endpoint, 'original')
  expect(await loadContainerTunnels(root, 'host', [host])).toEqual([
    { port: 42768, request: { ...request, path: '/', install: false } }
  ])
  expect(await loadContainerTunnels(root, 'other', [host])).toEqual([])
  expect(await loadContainerTunnels(root, 'host', [])).toEqual([])
  host.endpoints[0]!.publicKeyB64 = 'replaced'
  expect(await loadContainerTunnels(root, 'host', [host])).toEqual([])
})

it('keeps the source engine and ignores incomplete IDs', () => {
  expect(
    parseSshContainerList(`bad\tdev\tx\tUp\n${id}\tdev\tnode:22\tUp 2 minutes\r\n`, 'podman')
  ).toEqual([{ runtime: 'podman', id, name: 'dev', image: 'node:22', status: 'Up 2 minutes' }])
})
