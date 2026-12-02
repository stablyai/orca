import { screen } from '@testing-library/react'

// Why: WorktreeContextMenuView renders the popup through React.lazy + Suspense. The first open in
// a test file pays a cold module import plus React's 300ms Suspense reveal throttle, which overran
// findByRole's 1s default on loaded CI runners. Suites call this from beforeAll to warm the module.
export async function preloadWorktreeContextMenuPopup(): Promise<void> {
  await import('./WorktreeContextMenuPopup')
}

// Why: even warm, the first open can still wait on the lazy boundary's reveal under load.
export function findWorktreeMenu(): Promise<HTMLElement> {
  return screen.findByRole('menu', undefined, { timeout: 5_000 })
}
