import { expect, it } from 'vitest'
import type { SettingsRenderContext } from './settings-render-context'
import { renderSetupGuideSettingsSection } from './settings-setup-workflow-section-renderers'

// The checklist has no Host menu: a server picked on another page must not have its logins changed unseen.
it('keeps the onboarding checklist on this computer while a server is picked', () => {
  const context: SettingsRenderContext = Object.assign(Object.create(null), {
    model: {
      isWebClient: false,
      settingsHostScope: {
        target: { kind: 'environment', environmentId: 'build-box' },
        available: true
      }
    },
    navigation: { getSectionSearchEntries: () => [] },
    view: { isSectionMounted: () => true }
  })

  const section = renderSetupGuideSettingsSection(context, (_key: string) => '')

  expect(section.props.children.props.hostScope).toEqual({
    target: { kind: 'local' },
    available: true
  })
})
