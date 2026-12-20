import path, { isAbsolute, resolve, type posix } from 'node:path'

const PROVIDER_ROOT_MAX_LENGTH = 32_768

type HomePathApi = Pick<typeof posix, 'dirname' | 'isAbsolute' | 'relative' | 'sep'>

/** Apply Kiro's root/home/ancestor rejection to every provider override so unrelated top-level folders cannot become skill roots. */
export function isUsableProviderHome(
  candidate: string,
  userHome: string,
  pathApi: HomePathApi
): boolean {
  if (pathApi.dirname(candidate) === candidate) {
    return false
  }
  const toUserHome = pathApi.relative(candidate, userHome)
  return (
    toUserHome === '..' ||
    toUserHome.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(toUserHome)
  )
}

export function normalizedRoot(value: string | undefined): string | null {
  const candidate = value?.trim()
  if (
    !candidate ||
    candidate.length > PROVIDER_ROOT_MAX_LENGTH ||
    candidate.includes('\0') ||
    !isAbsolute(candidate)
  ) {
    return null
  }
  return resolve(candidate)
}

export function resolveProviderHome(value: string | undefined, home: string): string | null {
  const candidate = normalizedRoot(value)
  return candidate && isUsableProviderHome(candidate, path.resolve(home), path) ? candidate : null
}
