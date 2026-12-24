// Older Bash can spin at the next exit after `command exec`. Opening the path on exec
// directly would instead kill a POSIX shell on open failure, bypassing the caller's fallback.
// Open it on the group, then keep a duplicate. The group restores fd 3 and stderr on return.
export function openPosixLockDescriptor(
  fd: 6 | 7 | 8 | 9,
  mode: '<' | '>>' | '<>',
  path: string,
  quiet = true
): string {
  const duplicate = mode === '<' ? '<&' : '>&'
  return `{ exec ${fd}${duplicate}3; } ${quiet ? '2>/dev/null ' : ''}3${mode}${path}`
}
