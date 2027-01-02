// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { SettingsRenderContext } from './settings-render-context'
import { renderSetupGuideSettingsSection } from './settings-setup-workflow-section-renderers'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { useSettingsStoreModel } from './use-settings-store-model'

// The checklist has no Host menu: a server picked on another page must not have its logins changed unseen.
it('shows the default host in the checklist tick and card while a server is picked', async () => {
  const account = { displayName: 'Ada Example', email: 'ada@example.com' }
  const linearStatus = {
    connected: true,
    viewer: { ...account, organizationName: 'Example Org' },
    workspaces: [{ id: 'w1', organizationId: 'w1', organizationName: 'Example Org', ...account }]
  }
  vi.stubGlobal('api', {
    linear: { status: async () => linearStatus },
    jira: { status: async () => ({ connected: false, viewer: null }) },
    preflight: { check: async () => ({ git: { installed: true }, gh: { installed: false } }) }
  })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/fixture'), defaultTuiAgent: 'claude' },
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'build-box', name: 'Build box' })],
    runtimeEnvironmentCatalogHydrated: true,
    linearStatus,
    linearStatusChecked: true,
    linearStatusContextKey: 'local#0'
  })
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
  expect(screen.getByText('Done')).toBeTruthy()
  expect(document.body.textContent).toContain('Linear connected for tasks')
})
