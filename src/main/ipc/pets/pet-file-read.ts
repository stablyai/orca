import { readFile } from 'node:fs/promises'
import { resolvePetFile } from './pet-storage-paths'

/** Bytes of an imported pet; `kind` is absent on pets saved before bundles existed. */
export async function readPetFile(
  id: string,
  fileName: string,
  kind: 'image' | 'bundle' = 'image'
): Promise<ArrayBuffer | null> {
  const filePath = resolvePetFile(id, fileName, kind)
  if (!filePath) {
    return null
  }
  try {
    const buf = await readFile(filePath)
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  } catch (error) {
    console.warn('[pet-overlay] pet:read failed', error)
    return null
  }
}
