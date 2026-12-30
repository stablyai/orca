export function deleteEnvKey(
  env: Record<string, string | undefined>,
  key: string,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    delete env[key]
    return
  }
  const wanted = key.toUpperCase()
  for (const existing of Object.keys(env)) {
    if (existing.toUpperCase() === wanted) {
      delete env[existing]
    }
  }
}
