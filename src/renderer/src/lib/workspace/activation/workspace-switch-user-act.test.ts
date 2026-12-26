import { afterEach, expect, it, vi } from 'vitest'
import { installUserInputTaskTracking } from './user-input-task'
import { noteUserWorkspaceOpen, takeRecentWorkspaceSwitchWake } from './workspace-switch-user-act'

afterEach(() => {
  vi.unstubAllGlobals()
})

it("counts an open made in the user's click, but not Orca's own pick or a later open", async () => {
  const listeners = new Map<string, (event: { isTrusted: boolean }) => void>()
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event: { isTrusted: boolean }) => void) =>
      listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type)
  })
  const stop = installUserInputTaskTracking()
  const click = (isTrusted: boolean): void => listeners.get('click')!({ isTrusted })
  const wakes = (workspaceKey: string): boolean => takeRecentWorkspaceSwitchWake(workspaceKey, 'x')

  click(false)
  noteUserWorkspaceOpen('repo::/scripted', undefined)
  click(true)
  await Promise.resolve()
  noteUserWorkspaceOpen('repo::/clicked', undefined)
  noteUserWorkspaceOpen('repo::/successor', 'automatic')
  await new Promise((resolve) => setTimeout(resolve))
  noteUserWorkspaceOpen('repo::/polled', undefined)
  stop()

  expect(
    ['scripted', 'clicked', 'successor', 'polled'].filter((name) => wakes(`repo::/${name}`))
  ).toEqual(['clicked'])
})
