// Where a secret request's value goes, and the one call that sends it. A workspace made from a linked
// Cloud project saves through the project's variables (this workspace, personal, project); any other
// Cloud workspace keeps the account routes (personal, or the repository's value labelled Project).
// The value is passed straight through and never kept here.
import { useEffect, useState } from 'react'
import type { OrcaCloudWorkspaceTarget } from '../../../../shared/hosted-sandbox/cloud-project-api'
import type { CloudSecretsErrorCode } from '../../../../shared/cloud-secrets/cloud-secrets-wire'
import type { SecretRequestScope } from '../../../../shared/secret-request-contract'

/** Control-plane refusals: the person can fix the name or value. Anything else may not have arrived. */
const PROJECT_REFUSALS = new Set(['invalid_request', 'forbidden', 'not_found', 'conflict'])

export type SecretRequestSaveResult =
  | { ok: true }
  | { ok: false; kind: 'refused'; code: CloudSecretsErrorCode | null; message: string | null }
  | { ok: false; kind: 'transport' }

/** The linked project's view of this workspace; null while unknown or when it isn't one. */
export function useSecretRequestWorkspaceTarget(
  environmentId: string,
  worktreeId: string | null
): OrcaCloudWorkspaceTarget | null {
  const [target, setTarget] = useState<OrcaCloudWorkspaceTarget | null>(null)
  useEffect(() => {
    let cancelled = false
    const api = window.api?.orcaCloudProjects
    setTarget(null)
    if (!api || !worktreeId) {
      return
    }
    void api
      .workspaceTarget(environmentId, worktreeId)
      .then((answer) => {
        if (!cancelled && answer.ok) {
          setTarget(answer.data)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [environmentId, worktreeId])
  return target
}

/** Narrowest first, so the card's default is the least shared place: one workspace, then you. */
export function secretRequestScopes(args: {
  target: OrcaCloudWorkspaceTarget | null
  sharedWorkspace: boolean
  repoWritable: boolean
}): SecretRequestScope[] {
  const { target, sharedWorkspace } = args
  if (target) {
    const scopes: SecretRequestScope[] = []
    // A shared workspace gets neither its owner's personal values nor thread values.
    if (target.canWrite.thread && !sharedWorkspace) {
      scopes.push('thread')
    }
    if (target.canWrite.personal && !sharedWorkspace) {
      scopes.push('personal')
    }
    if (target.canWrite.project) {
      scopes.push('project')
    }
    return scopes
  }
  if (sharedWorkspace) {
    return args.repoWritable ? ['repo'] : []
  }
  return args.repoWritable ? ['personal', 'repo'] : ['personal']
}

/** The agent's hint in the card's terms: without a Cloud project, Project is the repository's value
 *  and there is no This workspace. */
export function secretRequestCardHint(
  hint: Exclude<SecretRequestScope, 'repo'>,
  projectWorkspace: boolean
): SecretRequestScope | null {
  if (projectWorkspace) {
    return hint
  }
  return hint === 'project' ? 'repo' : hint === 'thread' ? null : hint
}

export async function saveSecretRequestValue(args: {
  target: OrcaCloudWorkspaceTarget | null
  scope: SecretRequestScope
  repoKey: string | null
  name: string
  value: string
}): Promise<SecretRequestSaveResult> {
  const { target, scope, name, value } = args
  if (target && scope !== 'repo') {
    const api = window.api?.orcaCloudProjects
    if (!api) {
      return { ok: false, kind: 'transport' }
    }
    const answer = await api
      .setVariable(target.projectId, name, value, { scope, sandboxId: target.sandboxId })
      .catch(() => null)
    if (answer?.ok) {
      return { ok: true }
    }
    return answer && PROJECT_REFUSALS.has(answer.error.code)
      ? { ok: false, kind: 'refused', code: null, message: answer.error.message }
      : { ok: false, kind: 'transport' }
  }
  const api = window.api?.cloudSecrets
  if (!api) {
    return { ok: false, kind: 'transport' }
  }
  const put =
    scope === 'repo' && args.repoKey
      ? { scope: 'repo' as const, repo: args.repoKey }
      : { scope: 'personal' as const }
  const result = await api.put({ target: put, name, value }).catch(() => null)
  if (result?.ok) {
    return { ok: true }
  }
  const code: CloudSecretsErrorCode = result?.ok === false ? result.error : 'unknown'
  return code === 'unavailable' || code === 'timeout' || code === 'unknown'
    ? { ok: false, kind: 'transport' }
    : { ok: false, kind: 'refused', code, message: null }
}
