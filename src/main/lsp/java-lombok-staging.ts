import { randomBytes } from 'node:crypto'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { streamFileSha256 } from './java-lombok-allowlist'

async function sha256OrNull(filePath: string): Promise<string | null> {
  try {
    return await streamFileSha256(filePath)
  } catch {
    return null
  }
}

/**
 * The JVM opens a -javaagent jar long after discovery hashed it, and the build cache is writable by
 * build tools. Copy the jar into a directory only this user owns, hash that copy, and load the copy,
 * so the bytes the JVM reads are the bytes that matched the allowlist.
 */
export async function stageVerifiedLombokJar(
  sourcePath: string,
  expectedSha256: string,
  stagingDir: string
): Promise<string | null> {
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })
  // Content-addressed name: a running jdtls may hold an older copy open (Windows forbids replacing it).
  const stagedPath = join(stagingDir, `lombok-${expectedSha256}.jar`)
  if ((await sha256OrNull(stagedPath)) === expectedSha256) {
    return stagedPath
  }
  const tempPath = join(stagingDir, `.lombok-${randomBytes(8).toString('hex')}.tmp`)
  try {
    await copyFile(sourcePath, tempPath)
    await chmod(tempPath, 0o600)
    if ((await sha256OrNull(tempPath)) !== expectedSha256) {
      return null
    }
    await rename(tempPath, stagedPath)
    return stagedPath
  } catch {
    // A concurrent session may have published the same copy first.
    return (await sha256OrNull(stagedPath)) === expectedSha256 ? stagedPath : null
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined)
  }
}
