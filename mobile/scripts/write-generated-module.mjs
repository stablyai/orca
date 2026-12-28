import { readFile, writeFile } from 'node:fs/promises'

// Leave Metro's watched sources alone on a repeat install.
export async function writeGeneratedModule(file, source) {
  const bytes = Buffer.from(source)
  try {
    if ((await readFile(file)).equals(bytes)) {
      return
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
  await writeFile(file, bytes)
}
