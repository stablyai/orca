export function computerProviderUnavailableMessage(platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return [
      'computer-use has no native macOS provider in the selected runtime layout.',
      'Headless orcad artifacts do not ship Orca Computer Use.app; an installed desktop helper elsewhere on disk is not part of that runtime.',
      'Use the desktop runtime on the intended Mac, or for local development run pnpm build:computer-macos and restart Orca from this worktree. macOS requires Darwin 22 or later.'
    ].join(' ')
  }
  if (platform === 'linux' || platform === 'win32') {
    const runtime =
      platform === 'linux' ? 'computer-use-linux/runtime.py' : 'computer-use-windows/runtime.ps1'
    return `Computer use isn't available on this host: its Orca install has no ${runtime}. On an Orca server installed before computer use shipped with it, update or reprovision the server.`
  }
  return `computer-use has no native provider for ${platform}`
}
