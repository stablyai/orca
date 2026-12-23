import { expect, it } from 'vitest'
import {
  createdSetupNeedsNewerHostLine,
  createdWorkspaceWarning,
  hostNewWorktreeSessionRoute,
  readCreatedWorkspaceWarning
} from './host-new-worktree-session-route'

const route = (hostWarning: string | undefined, setup: boolean) =>
  Object.fromEntries(
    new URLSearchParams(
      hostNewWorktreeSessionRoute(
        'host-1',
        'wt-1',
        'feature',
        createdWorkspaceWarning(hostWarning, setup ? { setupNeedsNewerHost: true } : undefined)
      ).split('?')[1]
    )
  )

// Older pages and shells read only `warning`; newer ones get the flag and the host's own words.
it('carries the setup flag beside the joined warning that older readers show', () => {
  const line = createdSetupNeedsNewerHostLine()
  const both = route('Startup terminal failed.', true)
  const only = route(undefined, true)
  expect([both, only, route('Startup terminal failed.', false)]).toEqual([
    {
      name: 'feature',
      created: '1',
      warning: `Startup terminal failed. ${line}`,
      setup: 'update',
      hostWarning: 'Startup terminal failed.'
    },
    { name: 'feature', created: '1', warning: line, setup: 'update' },
    { name: 'feature', created: '1', warning: 'Startup terminal failed.' }
  ])
  expect([
    readCreatedWorkspaceWarning(both),
    readCreatedWorkspaceWarning(only),
    readCreatedWorkspaceWarning({ warning: both.warning })
  ]).toEqual([
    { text: 'Startup terminal failed.', setupUpdate: true },
    { text: '', setupUpdate: true },
    { text: `Startup terminal failed. ${line}`, setupUpdate: false }
  ])
  // Past the shell's route cap the flag is dropped, never the route.
  const long = route('x'.repeat(1000), true)
  expect([long.setup, long.warning?.endsWith(line)]).toEqual([undefined, true])
})
