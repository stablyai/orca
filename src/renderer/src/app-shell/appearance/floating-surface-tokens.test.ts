import { expect, it } from 'vitest'
import { hexToRgb } from '../../../../shared/color/rgba-contrast'
import { applyPluginAppTheme } from './document-theme'
import type { ColorProbe } from './plugin-theme-tokens'

const probe: ColorProbe = (value) => (/^#[0-9a-f]{3,6}$/i.test(value) ? hexToRgb(value) : null)

// Text on every floating surface is the theme's --popover-foreground, checked only against its --popover.
it('paints an app theme’s --popover under every surface that shows popover text', () => {
  const painted = new Map<string, string>()
  applyPluginAppTheme(
    {
      id: 'true-black',
      revision: '1',
      base: 'dark',
      tokens: { '--popover': '#000000', '--popover-foreground': '#777777' }
    },
    {
      root: {
        style: {
          setProperty: (token: string, value: string | null) => {
            painted.set(token, value ?? '')
          },
          removeProperty: (token: string) => {
            painted.delete(token)
            return ''
          }
        }
      },
      probe,
      builtIns: () => ({ '--popover': '#171717', '--popover-foreground': '#f0f0f0' }),
      storage: null
    }
  )
  for (const surface of ['--floating-surface', '--dialog-surface', '--panel-surface']) {
    expect(painted.get(surface), surface).toBe('#000000')
  }
})
