// Seatbelt denies LaunchServices, so even hidden or headless GUI processes abort before any JavaScript runs.
export function assertMacGuiLaunchAllowed() {
  if (process.platform === 'darwin' && process.env.CODEX_SANDBOX === 'seatbelt') {
    throw new Error(
      'Electron and Chromium crash inside the macOS Codex sandbox. Run this command outside the Codex sandbox, with approval.'
    )
  }
}
