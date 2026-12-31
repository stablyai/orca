import { createHash } from 'node:crypto'

export type CellAdmissionMembership = {
  existingOnly: string[]
  migrationOnly: string[]
  general: string[]
}

export function normalizeMembership(input: CellAdmissionMembership): CellAdmissionMembership {
  const membership = {
    existingOnly: [...input.existingOnly].sort(),
    migrationOnly: [...input.migrationOnly].sort(),
    general: [...input.general].sort()
  }
  const all = [...membership.existingOnly, ...membership.migrationOnly, ...membership.general]
  if (new Set(all).size !== all.length) {
    throw new Error('admission_selector_duplicate_cell')
  }
  return membership
}

export function encodeMembership(membership: CellAdmissionMembership): string {
  return JSON.stringify(normalizeMembership(membership))
}

export function decodeMembership(value: string): CellAdmissionMembership {
  const parsed = JSON.parse(value) as Partial<CellAdmissionMembership>
  if (
    !Array.isArray(parsed.existingOnly) ||
    !Array.isArray(parsed.migrationOnly) ||
    !Array.isArray(parsed.general) ||
    [...parsed.existingOnly, ...parsed.migrationOnly, ...parsed.general].some(
      (cellId) => typeof cellId !== 'string'
    )
  ) {
    throw new Error('admission_selector_invalid_membership')
  }
  return normalizeMembership({
    existingOnly: parsed.existingOnly as string[],
    migrationOnly: parsed.migrationOnly as string[],
    general: parsed.general as string[]
  })
}

export function membershipSha256(encoded: string): string {
  return createHash('sha256').update(encoded).digest('hex')
}
