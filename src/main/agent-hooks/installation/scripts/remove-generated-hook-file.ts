import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

export function removeGeneratedHookFile(path: string, expected: string): void {
  try {
    if (lstatSync(path).isFile() && readFileSync(path, 'utf8') === expected) {
      unlinkSync(path)
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}
