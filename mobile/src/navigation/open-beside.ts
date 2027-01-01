import type { Beside } from './open-beside.web'

export type { Beside }

// Only Home's page can stand beside the screens it opens (open-beside.web.ts).
export const useOpenOverHome = (): (() => void) | null => null

export const shownBeside = (): Beside | null => null

export const useShownBeside = (): Beside | null => null

export const useIsBesideHome = (): boolean => false

export const useOpensBeside = (): boolean => false

export const openUnasked = (open: () => void): void => open()

export const isOpeningUnasked = (): boolean => false

export const setStepping = (_next: boolean): void => {}

export const useIsStepping = (): boolean => false

export const useIsUnasked = (): boolean => false

export const useHasBeside = (): boolean => false

export const useAutomationBeside = (): string | null => null

export function useShowBeside(
  _hostId: string,
  _targetId: string,
  _paneKey: string | undefined
): void {}

export const useNothingBeside = (): boolean => true

export function useIsBeside(
  _hostId: string | undefined,
  _targetId: string,
  _paneKey?: string
): boolean {
  return false
}
