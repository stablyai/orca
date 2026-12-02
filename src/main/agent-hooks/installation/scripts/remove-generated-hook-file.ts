import { lstat, readFile, unlink } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

export async function removeGeneratedHookFile(path: string, expected: string): Promise<void> {
  try {
    if ((await lstat(path)).isFile() && (await readFile(path, 'utf8')) === expected) {
      await unlink(path)
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}
