// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { SettingsRenderContext } from './settings-render-context'
import { renderSetupGuideSettingsSection } from './settings-setup-workflow-section-renderers'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { useSettingsStoreModel } from './use-settings-store-model'

// The checklist has no Host menu: neither a picked server nor the active workspace's may stand in for the default host.
it('reads code hosts from the default host in the checklist tick and cards', async () => {
  const account = { authenticated: true, installed: true }
  const signedOut = { git: { installed: true }, gh: { installed: true, authenticated: false } }
  const check = vi.fn(async () => signedOut)
  vi.stubGlobal('api', {
    linear: { status: async () => ({ connected: false, viewer: null }) },
    jira: { status: async () => ({ connected: false, viewer: null }) },
    preflight: { check }
  })
  const hostId = toRuntimeExecutionHostId('build-box')
  const repo = {
    id: 'r1',
    path: '/srv/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: hostId
  }
  const worktree = makeWorktree({ id: 'r1::/srv/app', repoId: 'r1', path: '/srv/app', hostId })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/fixture'), defaultTuiAgent: 'claude' },
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'build-box', name: 'Build box' })],
    runtimeEnvironmentCatalogHydrated: true,
    repos: [repo],
    worktreesByRepo: { r1: [worktree] },
    activeWorktreeId: worktree.id,
    preflightStatus: { git: { installed: true }, gh: account },
    preflightStatusChecked: true,
    preflightStatusContextKey: localPreflightContextKey({
      runtimeContextKey: getEnvironmentRuntimeContextKey('build-box')
    }),
    preflightStatusHost: {
      target: { kind: 'environment', environmentId: 'build-box' },
      followsWorkspace: true
    },
    refreshPreflightStatus: async () => {}
  })
  expect(getLocalPreflightContext(useAppStore.getState())?.runtimeContextKey).toBe(
    getEnvironmentRuntimeContextKey('build-box')
  )
  let pick = (_id: string): void => {}
  function Page() {
    const model = useSettingsStoreModel()
    pick = (environmentId) => model.setSettingsHostChoice({ kind: 'environment', environmentId })
    const context: SettingsRenderContext = Object.assign(Object.create(null), {
      model,
      navigation: { getSectionSearchEntries: () => [] },
      view: { isSectionMounted: () => true }
    })
    return renderSetupGuideSettingsSection(context)
  }
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(
        ConfirmationDialogProvider,
        null,
        createElement(ActiveSettingsSectionProvider, { value: 'setup-guide' }, createElement(Page))
      )
    )
  )
  await act(async () => pick('build-box'))
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: /Connect integrations/ }))
  )
  expect(check).toHaveBeenCalled()
  expect(screen.queryByText('Done')).toBeNull()
  expect(document.body.textContent).not.toContain('GitHub connected for review status')

  check.mockResolvedValue({ ...signedOut, gh: account })
  await act(async () => fireEvent.click(screen.getAllByRole('button', { name: /Re-check/ })[0]!))
  expect(screen.getAllByText('Done').length).toBeGreaterThan(0)
  expect(document.body.textContent).toContain('GitHub connected for review status')
})
