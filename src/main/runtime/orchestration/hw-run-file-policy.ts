import { lstatSync } from 'node:fs'
import { dirname, isAbsolute, normalize } from 'node:path'
import Database from '../../sqlite/sync-database'
import type { HwRunPrincipal, HwRunProjectState } from './hw-run-admission'

function requireAdministratorPolicy(path: string): void {
  if (process.platform !== 'linux' || !isAbsolute(path) || normalize(path) !== path) {
    throw new Error('HW-run policy requires a canonical absolute Linux path.')
  }
  for (let current = path; ; current = dirname(current)) {
    const info = lstatSync(current)
    if (
      info.uid !== 0 ||
      (info.mode & 0o022) !== 0 ||
      (current === path ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
    ) {
      throw new Error('HW-run policy must be administrator-controlled.')
    }
    if (dirname(current) === current) {
      break
    }
  }
}

export function readHwRunProjectState(
  path: string,
  principal: HwRunPrincipal,
  nativeRepoId: string
): HwRunProjectState | undefined {
  try {
    requireAdministratorPolicy(path)
    const policy = new Database(path, { readonly: true, fileMustExist: true, timeout: 0 })
    try {
      policy.pragma('trusted_schema = OFF')
      const state = policy
        .prepare(
          `SELECT p.state FROM approved_projects p CROSS JOIN orchestrator_roles r
           WHERE p.repo_id = ? AND r.issuer = ? AND r.subject = ? AND r.active = 1`
        )
        .get(nativeRepoId, principal.issuer, principal.subject)?.state
      return state === 'active' || state === 'paused' || state === 'revoked' ? state : undefined
    } finally {
      policy.close()
    }
  } catch {
    return undefined
  }
}
