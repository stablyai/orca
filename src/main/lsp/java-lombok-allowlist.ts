import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

/**
 * Official Lombok jar SHA-256 allowlist (JDK 21+ releases: 1.18.30 through 1.18.48).
 *
 * Source: https://repo1.maven.org/maven2/org/projectlombok/lombok/<version>/lombok-<version>.jar
 * Each digest was computed from the HTTPS download and cross-checked against Maven Central's
 * published `.sha1` (and `.sha256` where published).
 *
 * To add a new release `<v>`:
 *   curl -fsSL "https://repo1.maven.org/maven2/org/projectlombok/lombok/<v>/lombok-<v>.jar" -o /tmp/lombok.jar
 *   curl -fsSL "https://repo1.maven.org/maven2/org/projectlombok/lombok/<v>/lombok-<v>.jar.sha1"
 *   sha1sum /tmp/lombok.jar && sha256sum /tmp/lombok.jar
 */
export const OFFICIAL_LOMBOK_JAR_SHA256: Readonly<Record<string, string>> = {
  '1.18.30': '14151b47582d570b4de16a147ece3bdbd19ace4aee5bde3a5578c87db9ecb998',
  '1.18.32': '97574674e2a25f567a313736ace00df8787d443de316407d57fc877d9f19a65d',
  '1.18.34': 'c27d6b2aff56241d1b07fcbcc6b183709e6b432c80f7374eeb1d823e86d4b81a',
  '1.18.36': '73b6b05b6a2d365b700bab08d30f94de9d336490bc0acce5b6181fef48cbf18e',
  '1.18.38': '1e1e427c36ff63c44fd30ef292d9e773ea3154460ab6265d3fed7e6f5bc50fb9',
  '1.18.40': 'b764c3a1b0c86748c9e2e80d64e03d45402ce3edeb631fa81e30a56bffa6daf3',
  '1.18.42': '3488a4e9994c26596baaceebee58cad36a50e3bdaec5be72b5834d3c3b560306',
  '1.18.44': 'c6e91bfdc358bb1efb25ee185e95aaf9b600043e5f81d03bd76aefc01035bf86',
  '1.18.46': '01f7b1a015e33e2b62d5f5f37053306357ab1415fd181fcba7794f5d198c1126',
  '1.18.48': '85477a4655ebb2c074a9099cfb749be454449fee564d4282610df1b85f7c508b'
}

export type LombokHashVerification = 'verified' | 'unknown-version' | 'sha256-mismatch'

export function verifyLombokJarHash(
  version: string,
  sha256: string,
  allowlist: Readonly<Record<string, string>> = OFFICIAL_LOMBOK_JAR_SHA256
): LombokHashVerification {
  if (!Object.hasOwn(allowlist, version)) {
    return 'unknown-version'
  }
  return allowlist[version].toLowerCase() === sha256.toLowerCase() ? 'verified' : 'sha256-mismatch'
}

type CachedSha256 = {
  size: number
  mtimeMs: number
  sha256: string
}

const MAX_SHA256_CACHE_ENTRIES = 128
const sha256Cache = new Map<string, CachedSha256>()

export async function streamFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

export async function hashLombokJarSha256(
  filePath: string,
  fileInfo: { size: number; mtimeMs: number }
): Promise<string> {
  const cached = sha256Cache.get(filePath)
  if (cached && cached.size === fileInfo.size && cached.mtimeMs === fileInfo.mtimeMs) {
    return cached.sha256
  }
  const sha256 = await streamFileSha256(filePath)
  if (sha256Cache.size >= MAX_SHA256_CACHE_ENTRIES) {
    const oldestKey = sha256Cache.keys().next().value
    if (oldestKey !== undefined) {
      sha256Cache.delete(oldestKey)
    }
  }
  sha256Cache.set(filePath, {
    size: fileInfo.size,
    mtimeMs: fileInfo.mtimeMs,
    sha256
  })
  return sha256
}

export type RejectedLombokJar = {
  jarPath: string
  version: string
  reason: 'unknown-version' | 'sha256-mismatch'
  sha256?: string
}

export type DiscoveredLombokJar = {
  version: string
  jarPath: string
  size: number
  mtimeMs: number
}

export async function selectVerifiedLombokJar(
  orderedCandidates: readonly DiscoveredLombokJar[],
  allowlist: Readonly<Record<string, string>> = OFFICIAL_LOMBOK_JAR_SHA256
): Promise<{ selected: DiscoveredLombokJar | null; rejectedJars: RejectedLombokJar[] }> {
  const rejectedJars: RejectedLombokJar[] = []
  for (const candidate of orderedCandidates) {
    if (!Object.hasOwn(allowlist, candidate.version)) {
      rejectedJars.push({
        jarPath: candidate.jarPath,
        version: candidate.version,
        reason: 'unknown-version'
      })
      continue
    }
    let sha256: string
    try {
      sha256 = await hashLombokJarSha256(candidate.jarPath, candidate)
    } catch {
      continue
    }
    const status = verifyLombokJarHash(candidate.version, sha256, allowlist)
    if (status === 'verified') {
      return { selected: candidate, rejectedJars }
    }
    rejectedJars.push({
      jarPath: candidate.jarPath,
      version: candidate.version,
      reason: status,
      sha256
    })
  }
  return { selected: null, rejectedJars }
}
