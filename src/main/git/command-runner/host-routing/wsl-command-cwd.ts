/** cwdWord is the already quoted guest path or a shell word from wslGuestShellPaths. */
export function wslCommandCwd(
  cwdWord: string | null,
  failureExitCode?: number,
  checkoutRootOnly = false
): string {
  if (checkoutRootOnly) {
    if (!cwdWord) {
      throw new Error('A Git checkout requires a working directory')
    }
    // Apply the ceiling after login profiles, using the actual guest mount and physical parent.
    return (
      `cd -P ${cwdWord} || exit 128; ` +
      'unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE GIT_CEILING_DIRECTORIES || exit 128; ' +
      'GIT_CEILING_DIRECTORIES="${PWD%/*}"; ' +
      'case "$GIT_CEILING_DIRECTORIES" in *:*) echo "Git checkout parent contains a path-list separator" >&2; exit 128 ;; esac; ' +
      'export GIT_CEILING_DIRECTORIES="${GIT_CEILING_DIRECTORIES:-/}"; '
    )
  }
  if (!cwdWord) {
    return ''
  }
  return failureExitCode === undefined
    ? `cd ${cwdWord} && `
    : `cd ${cwdWord} || exit ${Math.trunc(failureExitCode)}; `
}
