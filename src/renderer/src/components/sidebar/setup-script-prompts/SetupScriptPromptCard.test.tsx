// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'
import SetupScriptPromptCard from './SetupScriptPromptCard'

const inspectImports = vi.hoisted(() =>
  vi.fn(async () => [
    { provider: 'package-manager', label: 'pnpm', setup: 'pnpm install', files: ['pnpm-lock.yaml'] }
  ])
)

vi.mock('@/runtime/repo-hooks/runtime-hooks-client', async (load) => ({
  ...(await load<object>()),
  checkRuntimeHooks: async () => ({
    status: 'ok',
    hasHooks: false,
    hooks: null,
    mayNeedUpdate: false
  }),
  inspectRuntimeSetupScriptImports: inspectImports
}))

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const repo: Repo = {
  id: 'r1',
  path: '/repo',
  displayName: 'repo',
  kind: 'git',
  badgeColor: '#888',
  addedAt: 1
}

it('keeps an edited setup script when the repo is checked again', async () => {
  useAppStore.setState({
    sidebarOpen: true,
    repos: [repo],
    activeRepoId: repo.id,
    settings: getDefaultSettings('/home')
  })
  render(
    <TooltipProvider>
      <SetupScriptPromptCard />
    </TooltipProvider>
  )
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox')
  expect(box.value).toBe('pnpm install')
  expect(inspectImports).toHaveBeenCalledTimes(1)

  const edited = 'pnpm install && cp ../.env .env'
  fireEvent.change(box, { target: { value: edited } })
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(edited)

  act(() => useAppStore.setState({ settings: getDefaultSettings('/home') }))
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(3))
  await act(async () => {})
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(edited)
})
