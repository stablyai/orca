// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalFileManagerIcon } from './local-file-manager-icon'
import { getOpenInAppPresets, OpenInApplicationIcon } from './open-in-app-catalog'

const VALID_1X1_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC'

afterEach(() => {
  cleanup()
})

describe('OpenInApplicationIcon', () => {
  it('renders every built-in preset icon from a bundled asset, never a network URL (#49526)', () => {
    const presets = getOpenInAppPresets()
    expect(presets.some((preset) => preset.id === 'positron')).toBe(true)
    for (const preset of presets) {
      const { container, unmount } = render(<OpenInApplicationIcon application={preset} />)
      const src = container.querySelector('img')?.getAttribute('src')
      expect(src, preset.id).toBeTruthy()
      expect(src, preset.id).not.toMatch(/^(https?:)?\/\//i)
      unmount()
    }
  })

  it('prefers sanitized custom iconDataUrl and ignores unsafe iconDataUrl values', () => {
    const valid = render(
      <OpenInApplicationIcon
        application={{ command: 'custom-ide', iconDataUrl: VALID_1X1_PNG_DATA_URL }}
      />
    )
    expect(valid.container.querySelector('img')?.getAttribute('src')).toBe(VALID_1X1_PNG_DATA_URL)
    valid.unmount()

    const unsafe = render(
      <OpenInApplicationIcon
        application={{ command: 'custom-ide', iconDataUrl: 'data:image/svg+xml,<svg/>' }}
      />
    )
    expect(unsafe.container.querySelector('img')).toBeNull()
    expect(unsafe.container.querySelector('svg')).not.toBeNull()
  })
})

describe('LocalFileManagerIcon', () => {
  it('renders bundled non-network icons for macOS, Windows, and Linux file managers', () => {
    for (const fileManager of ['finder', 'file-explorer', 'file-manager'] as const) {
      const { container, unmount } = render(<LocalFileManagerIcon fileManager={fileManager} />)
      const src = container.querySelector('img')?.getAttribute('src')
      expect(src, fileManager).toBeTruthy()
      expect(src, fileManager).not.toMatch(/^(https?:)?\/\//i)
      unmount()
    }
  })
})
