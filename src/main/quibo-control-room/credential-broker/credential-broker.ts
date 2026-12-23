import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { engineRpc } from '../engine-http-client'
import { listConfiguredOrgs, readOrgEngineToken } from '../org-registry'
import { readOrganisationIds } from '../org-stable-ids'
import { readSecretFile } from '../organisation-secrets/secret-file'
import { CannotSealError, openSecret } from '../organisation-secrets/secret-sealing'
import { fetchBranch, pushBranch } from './broker-git'
import { mayWriteTo, readForEngine, runGithubOperation } from './broker-github'
import { withBrokerProcesses, withoutSecrets, type BrokerTools } from './broker-process'
import {
  BrokerRefusal,
  BrokerRequestSchema,
  mayAgentAsk,
  type BrokerAnswer,
  type BrokerRequest
} from './broker-request'
import {
  changeBrokerSettings,
  readBrokerSettings,
  writeAuditLine,
  type AuditLine
} from './broker-settings'
import { launchCleanAgent } from './clean-agent-launch'

export const GITHUB_SECRET = 'GITHUB_TOKEN'
export const MISSING_SECRET = `No ${GITHUB_SECRET} is saved for this organisation. Add it in Settings > Secrets on the computer that runs its agents.`

type Asked = { orgId: string; request: BrokerRequest }

/** Checks a person started in this process: until one succeeds the switch is still off. */
const checks = new Map<string, { orgId: string; repositories?: Record<string, string> }>()

/** `owner/name` of a GitHub address, else null. */
export function githubSlug(address: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      address.trim()
    )
  return match && !/^\.+$/.test(match[2]) ? `${match[1]}/${match[2]}` : null
}

/**
 * Anyone on this computer who can reach the app may send an id. What it stands for is only taken
 * from an organisation's own engine, which made it for one call and forgets it here.
 */
async function askEngines(id: string): Promise<Asked> {
  const { organisations } = await readBrokerSettings()
  const allowed = new Set([
    ...organisations.map(({ orgId }) => orgId),
    ...[...checks.values()].map(({ orgId }) => orgId)
  ])
  const orgs = await listConfiguredOrgs()
  const ids = await readOrganisationIds(orgs)
  const answers = await Promise.all(
    orgs.map(async (org, index): Promise<Asked[]> => {
      const token = allowed.has(ids[index]) ? await readOrgEngineToken(org.engineTokenFile) : null
      if (!token) {
        return []
      }
      const schema = BrokerRequestSchema.nullable()
      const request = await engineRpc(org.engineUrl, token, 'broker.take', schema, [id]).catch(
        (): null => null
      )
      return request ? [{ orgId: ids[index], request }] : []
    })
  )
  const [asked, ...others] = answers.flat()
  if (!asked || others.length > 0) {
    throw new BrokerRefusal('No organisation of this computer asked for this.')
  }
  return asked
}

async function readRemote(folder: string, remote: string, tools: BrokerTools): Promise<string> {
  const { code, stdout } = await withBrokerProcesses(tools, ({ git }) =>
    // The configured address: rewrites in anybody's config must not count.
    git(['config', '--get', `remote.${remote}.url`], { cwd: folder })
  )
  const slug = code === 0 ? githubSlug(stdout) : null
  if (!slug) {
    throw new BrokerRefusal('This app has no GitHub repository.')
  }
  return slug
}

/** The repository as it was first seen: an agent can change the address in the shared Git config. */
async function pinnedSlug({ orgId, request }: Asked, tools: BrokerTools): Promise<string> {
  const { repository, remote } = request
  if (!repository) {
    throw new BrokerRefusal('This app has no Git repository.')
  }
  const given = githubSlug(repository)
  if (given) {
    return given
  }
  const folder = await realpath(repository)
  const current = await readRemote(folder, remote, tools)
  const saved = (await readBrokerSettings()).organisations.find((entry) => entry.orgId === orgId)
  const pinned = saved?.repositories[folder]
  if (!pinned) {
    await changeBrokerSettings((settings) => {
      const organisation = settings.organisations.find((entry) => entry.orgId === orgId)
      if (organisation) {
        organisation.repositories[folder] ??= current
      }
    })
    return current
  }
  if (pinned !== current) {
    throw new BrokerRefusal(
      `The Git address of this app changed from ${pinned} to ${current}. If you changed it, turn "Keep credentials away from agents" off and on again.`
    )
  }
  return pinned
}

/** The app's own Development value; null when it has none or only a copy of the organisation's. */
async function ownToken(
  repository: string | null,
  runtime: OrcaRuntimeService
): Promise<string | null> {
  const path = repository && !githubSlug(repository) ? await realpath(repository) : null
  const repo = runtime
    .listVisibleRepos()
    .find(
      (entry) =>
        path !== null &&
        getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID &&
        normalizeRuntimePathForComparison(entry.path) === normalizeRuntimePathForComparison(path)
    )
  const projectId = runtime
    .listVisibleProjectHostSetups()
    .find(
      (setup) => setup.hostId === LOCAL_EXECUTION_HOST_ID && repo && setup.repoId === repo.id
    )?.projectId
  if (!projectId) {
    return null
  }
  const bindings = getHostProjectSecretBindingStore()
  const bound = (await bindings.listSummaries(projectId)).some(({ name }) => name === GITHUB_SECRET)
  const copied = (await readSecretFile()).deliveries.some(
    (entry) => entry.projectId === projectId && entry.name === GITHUB_SECRET
  )
  if (!bound || copied) {
    return null
  }
  const { resolvedEnv } = await bindings.resolveEnv({
    projectId,
    declarations: [{ name: GITHUB_SECRET, required: true }],
    connectors: runtime.listProjects().find(({ id }) => id === projectId)?.config?.secretConnectors
  })
  if (!resolvedEnv[GITHUB_SECRET]) {
    throw new BrokerRefusal(`This app's own ${GITHUB_SECRET} could not be read on this computer.`)
  }
  return resolvedEnv[GITHUB_SECRET]
}

async function organisationToken(orgId: string): Promise<string> {
  const scope = { orgId, projectId: null, environment: null, name: GITHUB_SECRET }
  const kept = (await readSecretFile()).secrets.find(
    (entry) =>
      entry.orgId === orgId &&
      entry.projectId === null &&
      entry.environment === null &&
      entry.name === GITHUB_SECRET
  )
  if (!kept) {
    throw new BrokerRefusal(MISSING_SECRET)
  }
  return openSecret(scope, kept.sealed)
}

async function runCheck(
  asked: Asked,
  nonce: string,
  repositories: string[],
  runtime: OrcaRuntimeService,
  tools: BrokerTools
): Promise<BrokerAnswer> {
  const check = checks.get(nonce)
  if (!check || check.orgId !== asked.orgId) {
    throw new BrokerRefusal('Another computer runs this organisation. Turn this on there.')
  }
  const pins: Record<string, string> = {}
  for (const repository of repositories) {
    const folder = await realpath(repository).catch(() => null)
    const slug = folder
      ? await readRemote(folder, asked.request.remote, tools).catch(() => null)
      : null
    if (!folder || !slug) {
      continue
    }
    const token = (await ownToken(folder, runtime)) ?? (await organisationToken(asked.orgId))
    const allowed = await withBrokerProcesses(tools, (processes) =>
      mayWriteTo(processes, { slug, token })
    )
    if (!allowed) {
      throw new BrokerRefusal(`The saved ${GITHUB_SECRET} cannot write to ${slug}.`)
    }
    pins[folder] = slug
  }
  if (Object.keys(pins).length === 0) {
    throw new BrokerRefusal('No app of this organisation has a GitHub repository on this computer.')
  }
  check.repositories = pins
  return { ok: true, output: '' }
}

async function runOperation(
  asked: Asked,
  runtime: OrcaRuntimeService,
  tools: BrokerTools
): Promise<BrokerAnswer> {
  const { by, operation, workspacePath, remote, branch, base, repository } = asked.request
  if (by !== 'engine' && !mayAgentAsk(operation.kind)) {
    throw new BrokerRefusal('An agent cannot ask for this.')
  }
  if (operation.kind === 'check') {
    return runCheck(asked, operation.nonce, operation.repositories, runtime, tools)
  }
  if (operation.kind === 'launch') {
    return launchCleanAgent(runtime, operation)
  }
  const slug = await pinnedSlug(asked, tools)
  const token = (await ownToken(repository, runtime)) ?? (await organisationToken(asked.orgId))
  const answer = await withBrokerProcesses(tools, (processes) => {
    if (operation.kind === 'gh-read') {
      return readForEngine(processes, { slug, token }, operation.args)
    }
    if (operation.kind === 'push' || operation.kind === 'fetch') {
      if (!workspacePath) {
        throw new BrokerRefusal('This session has no workspace on this computer.')
      }
      const target = { slug, token, workspacePath, remote }
      return operation.kind === 'fetch'
        ? fetchBranch(processes, target, operation.branch)
        : pushBranch(processes, target, branch, base)
    }
    if (!branch) {
      throw new BrokerRefusal('This session has no branch of its own.')
    }
    return runGithubOperation(processes, { slug, token }, operation, { branch, base })
  })
  return { ...answer, output: withoutSecrets(answer.output, token) }
}

/** Runs what one engine asked for, and answers without ever quoting a credential. */
export async function runBrokerCall(
  id: string,
  runtime: OrcaRuntimeService,
  tools: BrokerTools = {}
): Promise<BrokerAnswer> {
  let asked: Asked | null = null
  let answer: BrokerAnswer
  try {
    asked = await askEngines(id)
    answer = await runOperation(asked, runtime, tools)
  } catch (error) {
    const output =
      error instanceof BrokerRefusal
        ? error.message
        : error instanceof CannotSealError
          ? 'This computer cannot seal secrets, so Quibo has none to use.'
          : // An unexpected message could quote what was being handled.
            'Quibo could not run this operation. Nothing else was tried in its place.'
    answer = { ok: false, refused: true, output }
  }
  if (asked) {
    const { who, repository, operation } = asked.request
    const outcome: AuditLine['outcome'] = answer.ok ? 'done' : answer.refused ? 'refused' : 'failed'
    await writeAuditLine({
      organisation: asked.orgId,
      who,
      operation: operation.kind,
      repository,
      outcome
    })
  }
  return answer
}

/** Runs `ask` while this process answers for `nonce`, and returns the repositories it proved. */
export async function whileChecking(
  orgId: string,
  nonce: string,
  ask: () => Promise<BrokerAnswer>
): Promise<Record<string, string>> {
  const check: { orgId: string; repositories?: Record<string, string> } = { orgId }
  checks.set(nonce, check)
  try {
    const answer = await ask()
    if (!answer.ok || !check.repositories) {
      throw new BrokerRefusal(answer.output)
    }
    return check.repositories
  } finally {
    checks.delete(nonce)
  }
}
