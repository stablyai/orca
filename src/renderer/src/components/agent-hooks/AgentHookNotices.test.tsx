// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Toaster } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentHookNotice } from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { AgentHookNotices } from './AgentHookNotices'

const originalApi = window.api

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
})

const broken = (
  agent: 'claude' | 'codex' | 'gemini',
  configPath: string
): AgentHookInstallStatus => ({
  agent,
  state: 'error',
  configPath,
  managedHooksPresent: false,
  detail: 'Could not parse',
  failureKind: 'parse'
})

/** Mounts the notices and returns main's side of them, plus every clipboard write. */
function mount() {
  let notify: (notice: AgentHookNotice) => void = () => {}
  const copied: string[] = []
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      settings: {
        ...originalApi?.settings,
        onAgentHookNotice: (callback: typeof notify) => {
          notify = callback
          return () => {}
        }
      },
      ui: { ...originalApi?.ui, writeClipboardText: async (text: string) => copied.push(text) }
    },
    configurable: true,
    writable: true
  })
  render(
    <TooltipProvider>
      <AgentHookNotices />
      <Toaster />
    </TooltipProvider>
  )
  const fail = (failed: AgentHookInstallStatus[]) =>
    act(async () =>
      notify({
        kind: 'settled',
        agents: failed.map((status) => status.agent),
        failed,
        explicit: true
      })
    )
  return { copied, fail }
}

it('copies every failed agent’s path, and shows a mixed batch as one toast without the syntax line', async () => {
  const { copied, fail } = mount()
  const claude = broken('claude', '/qa/.claude/settings.json')
  await fail([claude, broken('codex', '/qa/.codex/hooks.json')])
  await act(async () =>
    fireEvent.click(await screen.findByRole('button', { name: 'settings files' }))
  )
  expect(copied).toEqual(['/qa/.claude/settings.json\n/qa/.codex/hooks.json'])

  await fail([claude, { ...broken('codex', '/qa/.codex/hooks.json'), failureKind: undefined }])
  const [toast, ...others] = await screen.findAllByRole('alertdialog')
  expect(others).toEqual([])
  expect(toast.textContent).toBe('Couldn’t turn on live status for Claude and CodexTry again')
})

it('names two failed agents and counts three', async () => {
  const { fail } = mount()
  const agents = [broken('claude', '/qa/a'), broken('codex', '/qa/b'), broken('gemini', '/qa/c')]
  await fail(agents.slice(0, 2))
  await screen.findByRole('alertdialog', {
    name: 'Couldn’t turn on live status for Claude and Codex'
  })
  await fail(agents)
  await screen.findByRole('alertdialog', { name: 'Couldn’t turn on live status for 3 agents' })
})
