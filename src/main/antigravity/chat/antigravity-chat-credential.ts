/** `name` as the child will see it; Windows names are case-insensitive. */
export function envValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (platform !== 'win32') {
    return env[name]
  }
  const upper = name.toUpperCase()
  // Duplicates differing only in case: a set value wins over an empty one.
  const values = Object.entries(env)
    .filter(([key]) => key.toUpperCase() === upper)
    .map(([, value]) => value)
  return values.find((value) => value?.trim()) ?? values[0]
}

/** Whether `env` itself carries a non-empty GEMINI_API_KEY: what agy will start with. */
export function envHasGeminiApiKey(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): boolean {
  return Boolean(envValue(env, 'GEMINI_API_KEY', platform)?.trim())
}

/** Whether agy started with `env` signs in with gcloud (ADC) rather than its Google login. */
export function envSelectsAgyAdcAuth(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): boolean {
  const value = envValue(env, 'AGY_ADC_AUTH', platform)?.trim().toLowerCase()
  return Boolean(value) && value !== '0' && value !== 'false'
}

/** agy's environment for signing it in to Google: gcloud mode (AGY_ADC_AUTH) would bypass that. */
export function agyGoogleSignInEnv(
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[]
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !envToDelete.includes(key) && key.toUpperCase() !== 'AGY_ADC_AUTH'
    )
  )
}

export function agyOpensHostBrowser(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (['SSH_CLIENT', 'SSH_TTY', 'SSH_CONNECTION'].some((name) => envValue(env, name, platform))) {
    return false
  }
  return (
    platform === 'darwin' ||
    platform === 'win32' ||
    (platform === 'linux' &&
      ['DISPLAY', 'WAYLAND_DISPLAY'].some((name) => envValue(env, name, platform)?.trim()))
  )
}
