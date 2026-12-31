// Only Home's page can stand beside the screens it opens (open-beside.web.ts).
export const useOpenOverHome = (): (() => void) | null => null

export const useHasBeside = (): boolean => false

export function useShowBeside(
  _hostId: string,
  _targetId: string,
  _paneKey: string | undefined
): void {}

export const useIsRowLit = (
  _hostId: string | undefined,
  _targetId: string,
  active: boolean
): boolean => active

export function useIsBeside(
  _hostId: string | undefined,
  _targetId: string,
  _paneKey?: string
): boolean {
  return false
}
