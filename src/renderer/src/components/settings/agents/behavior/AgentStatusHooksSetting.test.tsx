// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { AgentHookRow } from './AgentStatusHooksSetting'

const originalApi = window.api

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
})

it('resubmits a failed Try again as a retry, so it cannot undo a newer choice', async () => {
  const sent: unknown[] = []
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      settings: {
        ...originalApi?.settings,
        // The first save fails to flush, like a rejected settings write.
        setAgentHookEnabled: async (args: unknown) => {
          sent.push(args)
          if (sent.length === 1) {
            throw new Error('flush failed')
          }
        }
      }
    },
    configurable: true,
    writable: true
  })
  const status: AgentHookInstallStatus = {
    agent: 'cursor',
    state: 'error',
    configPath: '/qa/.cursor/hooks.json',
    managedHooksPresent: true,
    detail: 'Permission denied'
  }
  render(
    <AgentHookRow
      agent="cursor"
      label="Cursor"
      selected={false}
      state={{ agent: 'cursor', present: true, failure: { status, removing: true } }}
      refresh={async () => {}}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Couldn’t remove CLI hooks for Cursor' }))
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  fireEvent.click(
    await screen.findByRole('button', { name: 'Cursor settings could not be saved. Try again.' })
  )
  const retry = { agent: 'cursor', enabled: false, retry: true }
  expect(sent).toEqual([retry, retry])
})
