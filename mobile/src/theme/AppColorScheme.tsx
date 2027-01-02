import type { ReactNode } from 'react'
import { GroundColorSchemeContext } from './use-mobile-color-scheme'

/** For a sheet or menu opened from a part on a ground of its own: it brings the app's. */
export function AppColorScheme({ children }: { children: ReactNode }) {
  return <GroundColorSchemeContext value={null}>{children}</GroundColorSchemeContext>
}
