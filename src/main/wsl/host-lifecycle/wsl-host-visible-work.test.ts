// Opening a host's work is the user's act: it lets background work launch past a held refusal.
import { expect, it } from 'vitest'
import { WslHostVisibleWork } from './wsl-host-visible-work'

it('forgets a held launch refusal only for hosts whose work just opened', () => {
  const forgotten: string[] = []
  const distros: Record<string, string> = { 'wsl:ubuntu': 'Ubuntu', 'wsl:debian': 'Debian' }
  const visible = new WslHostVisibleWork(
    {
      get: (id) =>
        distros[id]
          ? { environmentId: id, distro: distros[id], state: 'failed', detail: null }
          : undefined
    },
    () => ({ forgetLaunchRefusal: (distro) => forgotten.push(distro) })
  )
  visible.set(['wsl:ubuntu'], new Set())
  visible.set(['wsl:ubuntu', 'wsl:debian'], new Set())
  visible.set(['wsl:ubuntu', 'wsl:debian'], new Set())
  expect(forgotten).toEqual(['Ubuntu', 'Debian'])
})
