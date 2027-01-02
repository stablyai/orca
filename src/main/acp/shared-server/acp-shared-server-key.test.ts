import { expect, it } from 'vitest'
import { ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { resolveSharedServerOpenSpec } from './acp-shared-server-key'

it('keeps the provider marker assigned to a shared server out of envToDelete', async () => {
  const spec = await resolveSharedServerOpenSpec(
    {
      launch: {
        command: 'agy',
        args: ['acp'],
        cwd: '/tmp',
        env: { HOME: '/tmp' },
        envToDelete: [ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV]
      },
      options: {},
      agent: 'antigravity',
      dataDirectory: '/tmp',
      sharedToolProvider: 'antigravity'
    },
    undefined,
    undefined
  )
  expect(spec.launch.env?.[ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV]).toBe('antigravity')
  expect(spec.launch.envToDelete).not.toContain(ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV)
})

it('still deletes an inherited provider marker when no shared provider is assigned', async () => {
  const spec = await resolveSharedServerOpenSpec(
    {
      launch: {
        command: 'agy',
        args: ['acp'],
        cwd: '/tmp',
        env: { HOME: '/tmp' },
        envToDelete: [ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV]
      },
      options: {},
      agent: 'antigravity',
      dataDirectory: '/tmp'
    },
    undefined,
    undefined
  )
  expect(spec.launch.envToDelete).toContain(ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV)
})
