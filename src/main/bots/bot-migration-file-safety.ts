import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative } from 'node:path'

export const REFUSED_SECRET_FILE =
  /^(\.env.*|auth\.json|(openclaw|clawdbot|moltbot)\.json|auth-profiles.*|.*\.(pem|key|p12|keychain|keychain-db|sqlite|db|db-wal|db-shm)|.*(secret|token|credential|password).*)$/i

export const REFUSED_BINARY_OR_LOG_FILE =
  /^.*\.(log|log\.\d+|mp4|mov|avi|mkv|webm|zip|tar|tar\.gz|tgz|7z|dmg|iso|exe|dll|dylib|so|wasm|bin)$/i

export const REFUSED_FOLDER =
  /^(credentials|devices|identity|sessions|vault|mcp-tokens|logs|log|sandboxes|codex-home|\.git|node_modules|cache|\.cache|tmp|temp|dist|build|artifacts|recordings|videos|media|attachments)$/i

export const TEXT_FILE_EXTENSION =
  /\.(?:md|markdown|txt|json|jsonl|ya?ml|toml|ini|cfg|conf|sh|bash|zsh|fish|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|c|cpp|h|hpp|css|scss|html|xml|csv|tsv|sql|env)$/i

export function isWithinHome(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function targetRelPosix(homeReal: string, resolved: string): string {
  return relative(homeReal, resolved).replace(/\\/g, '/')
}

export async function isTargetContained(homeReal: string, targetPath: string): Promise<boolean> {
  let probe = targetPath
  while (probe !== homeReal && probe !== dirname(probe)) {
    const resolved = await realpath(probe).catch(() => null)
    if (resolved !== null) {
      return resolved === homeReal || isWithinHome(homeReal, resolved)
    }
    probe = dirname(probe)
  }
  return true
}

export function decodeTextFile(bytes: Buffer): string | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try {
      return new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2))
    } catch {
      return null
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2))
    } catch {
      return null
    }
  }
  if (bytes.includes(0)) {
    return null
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
