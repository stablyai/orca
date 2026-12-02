// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ActiveSettingsSectionProvider } from '@/components/settings/section-layout/SettingsSection'
import { PluginsSectionFrame } from './PluginsSectionFrame'

afterEach(() => {
  cleanup()
})

function frameElement(
  railPage: { onClose: () => void } | undefined,
  openKey: string | null
): React.JSX.Element {
  return (
    <TooltipProvider>
      <ActiveSettingsSectionProvider value="plugins">
        <PluginsSectionFrame
          railPage={railPage}
          page={{ openKey, back: vi.fn() }}
          featureEnabled
          count={44}
          headerAction={null}
        >
          <div />
        </PluginsSectionFrame>
      </ActiveSettingsSectionProvider>
    </TooltipProvider>
  )
}

describe('PluginsSectionFrame Alpha tag visibility', () => {
  it.each([
    ['rail page', { onClose: vi.fn() }],
    ['settings section', undefined]
  ])('omits the Alpha tag when a plugin detail page is open (%s)', (_home, railPage) => {
    const { container, rerender } = render(frameElement(railPage, null))
    expect(container.querySelector('[data-plugins-alpha-tag]')).not.toBeNull()

    rerender(frameElement(railPage, 'example.plugin'))
    expect(container.querySelector('[data-plugins-alpha-tag]')).toBeNull()
  })
})
