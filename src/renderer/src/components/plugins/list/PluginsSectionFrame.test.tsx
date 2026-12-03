// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ActiveSettingsSectionProvider } from '@/components/settings/section-layout/SettingsSection'
import { PluginsSectionFrame } from './PluginsSectionFrame'

const ALPHA_NOTICE = 'The plugin interface may change. Expect nuances.'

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

describe('PluginsSectionFrame Alpha tag', () => {
  it.each([
    ['rail page', { onClose: vi.fn() }],
    ['settings section', undefined]
  ])(
    'exposes the Alpha tag as role="note" on overview and omits it when a plugin detail page is open (%s)',
    (_home, railPage) => {
      const { rerender } = render(frameElement(railPage, null))
      const tag = screen.getByRole('note', { name: ALPHA_NOTICE })
      expect(tag.getAttribute('title')).toBe(ALPHA_NOTICE)

      rerender(frameElement(railPage, 'example.plugin'))
      expect(screen.queryByRole('note', { name: ALPHA_NOTICE })).toBeNull()
    }
  )
})
