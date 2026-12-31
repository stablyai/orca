/** Only Home's page can stand beside the screens it opens (open-beside.web.ts). */
export function useIsBeside(
  _hostId: string | undefined,
  _worktreeId: string,
  _paneKey?: string
): boolean {
  return false
}
