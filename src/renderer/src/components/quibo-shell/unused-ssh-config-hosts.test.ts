// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { installUnusedSshConfigHostsHold, unusedConfigHosts } from './unused-ssh-config-hosts'

vi.mock('./quibo-shell-mode', () => ({ shouldUseQuiboShell: () => true }))

const target = (id: string, host: string, extra: Partial<SshTarget> = {}): SshTarget => ({
  id,
  label: id,
  configHost: id,
  host,
  port: 22,
  username: 'me',
  source: 'ssh-config',
  ...extra
})
const targets = [
  target('github.com', 'github.com'),
  target('work-git', 'GitHub.com'),
  target('colima', '127.0.0.1'),
  target('tunnel', '127.0.0.1'),
  target('server', 'server.example'),
  target('typed-in', 'github.com', { source: 'manual' })
]
const idle = { folderWorkspaces: [], repos: [], sshConnectionStates: new Map() }

it('leaves out only imported hosts that nothing can or does run on', () => {
  expect([...unusedConfigHosts(targets, idle)]).toEqual(['github.com', 'work-git', 'colima'])

  const colima = [{ connectionId: 'colima' }]
  const hidden = (use: Partial<Parameters<typeof unusedConfigHosts>[1]>): boolean =>
    unusedConfigHosts(targets, { ...idle, ...use }).has('colima')
  expect(hidden({ repos: colima })).toBe(false)
  expect(hidden({ folderWorkspaces: colima })).toBe(false)
  expect(hidden({ sshConnectionStates: new Map([['colima', { status: 'connecting' }]]) })).toBe(
    false
  )
  expect(hidden({ sshConnectionStates: new Map([['colima', { status: 'disconnected' }]]) })).toBe(
    true
  )
})

it('waits for the projects, keeps every host when they cannot be listed, and puts one back', async () => {
  const listTargets = vi.fn(async () => targets)
  vi.stubGlobal('api', { ssh: { listTargets } })
  const listed = (): string[] => [...useAppStore.getState().sshTargetLabels.keys()]
  const all = targets.map(({ id }) => id)

  installUnusedSshConfigHostsHold()
  useAppStore.getState().setSshTargetsMetadata(targets)
  await Promise.resolve()
  expect(listTargets).not.toHaveBeenCalled()
  expect(listed()).toEqual(all)

  listTargets.mockRejectedValueOnce(new Error('offline'))
  useAppStore.setState({ startupSessionHydrated: true })
  await vi.waitFor(() => expect(listTargets).toHaveBeenCalledTimes(1))
  expect(listed()).toEqual(all)

  useAppStore.setState({ folderWorkspaces: [] })
  await vi.waitFor(() => expect(listed()).toEqual(['tunnel', 'server', 'typed-in']))
  expect(listTargets).toHaveBeenCalledTimes(2)

  useAppStore.getState().setSshConnectionState('colima', {
    targetId: 'colima',
    status: 'connected',
    error: null,
    reconnectAttempt: 0
  })
  await vi.waitFor(() => expect(listed()).toEqual(['colima', 'tunnel', 'server', 'typed-in']))
})
