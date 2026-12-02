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

function renderFrame(props: {
  railPage?: { onClose: () => void }
  openKey?: string | null
  count?: number | null
}): ReturnType<typeof render> {
  return render(
    <TooltipProvider>
      <ActiveSettingsSectionProvider value="plugins">
        <PluginsSectionFrame
          railPage={props.railPage}
          page={{ openKey: props.openKey ?? null, back: vi.fn() }}
          featureEnabled
          count={props.count ?? 44}
          headerAction={null}
        >
          <div>overview body</div>
        </PluginsSectionFrame>
      </ActiveSettingsSectionProvider>
    </TooltipProvider>
  )
}

describe('PluginsSectionFrame Alpha tag', () => {
  it('renders the Alpha tag beside the count on the rail page overview without an Alpha banner', () => {
    const { container } = renderFrame({ railPage: { onClose: vi.fn() }, count: 44 })

    expect(screen.queryByRole('note')).toBeNull()

    const count = container.querySelector('[data-rail-page-count]')
    expect(count?.textContent).toBe('44')

    const tag = screen.getByLabelText(ALPHA_NOTICE)
    expect(tag.tagName).toBe('SPAN')
    expect(tag.textContent).toBe('Alpha')
    expect(tag.getAttribute('title')).toBe(ALPHA_NOTICE)
    expect(tag.getAttribute('tabindex')).toBeNull()
    expect(count?.nextElementSibling).toBe(tag)
  })

  it('omits the Alpha tag on a plugin detail page when the heading is absent', () => {
    renderFrame({ railPage: { onClose: vi.fn() }, openKey: 'example.plugin' })

    expect(screen.queryByRole('heading', { name: 'Plugins' })).toBeNull()
    expect(screen.queryByLabelText(ALPHA_NOTICE)).toBeNull()
    expect(screen.queryByText('Alpha')).toBeNull()
  })

  it('renders the Alpha tag on Settings > Plugins overview and omits it on a detail page', () => {
    const { rerender } = renderFrame({ railPage: undefined, openKey: null })

    expect(screen.queryByRole('note')).toBeNull()
    const tag = screen.getByLabelText(ALPHA_NOTICE)
    expect(tag.textContent).toBe('Alpha')
    expect(tag.getAttribute('title')).toBe(ALPHA_NOTICE)

    rerender(
      <TooltipProvider>
        <ActiveSettingsSectionProvider value="plugins">
          <PluginsSectionFrame
            railPage={undefined}
            page={{ openKey: 'example.plugin', back: vi.fn() }}
            featureEnabled
            count={44}
            headerAction={null}
          >
            <div>detail body</div>
          </PluginsSectionFrame>
        </ActiveSettingsSectionProvider>
      </TooltipProvider>
    )

    expect(screen.queryByLabelText(ALPHA_NOTICE)).toBeNull()
    expect(screen.queryByText('Alpha')).toBeNull()
  })
})
