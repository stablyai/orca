export function macNativeBuildTriples(argv = [], env = process.env, arch = process.arch) {
  const requested = env.ORCA_MACOS_BUILD_ARCH
  if (requested !== undefined && requested !== 'host') {
    throw new Error('ORCA_MACOS_BUILD_ARCH must be host or unset (universal helpers).')
  }
  if (!requested && !argv.includes('--single-arch')) {
    return ['arm64-apple-macosx', 'x86_64-apple-macosx']
  }
  if (arch !== 'arm64' && arch !== 'x64') {
    throw new Error(`Unsupported macOS host architecture: ${arch}`)
  }
  return [arch === 'arm64' ? 'arm64-apple-macosx' : 'x86_64-apple-macosx']
}
