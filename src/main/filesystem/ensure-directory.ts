import { mkdir, stat } from 'node:fs/promises'

/** Creates the folder and its missing parents; an existing folder is fine. */
export async function ensureDirectory(directory: string): Promise<void> {
  try {
    await mkdir(directory, { recursive: true })
  } catch (error) {
    // Windows reports EPERM for an existing drive root such as R:\.
    if (!(await stat(directory).catch(() => null))?.isDirectory()) {
      throw error
    }
  }
}
