/** This process owns the PTY. Neither a client env nor an incidental Node fallback is proof. */
export function supportsWorkerLifecycleNodePtyOwner(
  owner: {
    platform: string
    versions: Readonly<Record<string, string | undefined>>
    env: Readonly<Record<string, string | undefined>>
  } = process
): boolean {
  return (
    owner.platform === 'darwin' &&
    typeof owner.versions.node === 'string' &&
    owner.versions.node.length > 0 &&
    !('bun' in owner.versions) &&
    Object.hasOwn(owner.env, 'ORCA_USE_RUST_PTY_HOST') &&
    owner.env.ORCA_USE_RUST_PTY_HOST === '0'
  )
}
