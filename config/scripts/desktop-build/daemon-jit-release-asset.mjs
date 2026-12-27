import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'

/** Writes the compressed file and the checksums daemon-jit-download.ts expects. */
export function packDaemonJitAsset(unpackedPath, outDir) {
  packReleaseAsset(unpackedPath, outDir, `orca-daemon-runtime-${process.platform}-${process.arch}`)
}

export function packReleaseAsset(unpackedPath, outDir, name) {
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const unpacked = readFileSync(unpackedPath)
  const packed = zstdCompressSync(unpacked, {
    params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: 1 }
  })
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, `${name}.zst`), packed)
  // The app checks the first line after the download and the second after unpacking.
  writeFileSync(
    join(outDir, `${name}.zst.sha256`),
    `${sha256(packed)}  ${name}.zst\n${sha256(unpacked)}  ${name}\n`
  )
}
