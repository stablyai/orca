// New bot → Orca Cloud's own fields: repository, base branch, environment, the creator's consent to
// run on their Claude login, and the publish policy. Loaded when Orca Cloud is picked.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { RepoOption, RepoOptionEnvironment } from './cloud-bot-repo-options'
import type { PolicyInput } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { cloudBotsCall } from './cloud-bots-call'
import {
  DEFAULT_PUBLISH_DRAFT,
  publishPolicyInput,
  type CloudBotPublishDraft
} from './cloud-bot-publish-policy'
import { useCloudBotClaudeLoginLink, type CloudBotLoginLink } from './cloud-bot-agent-login'
import { NEW_CLOUD_BOT_AGENT } from './cloud-bot-login-provider'
import { useLinkedCloudProjects } from './use-linked-cloud-projects'

export type CloudBotRepoOptionsLoad =
  | { state: 'loading' }
  | { state: 'ready'; repos: RepoOption[]; installUrl?: string }
  | { state: 'error'; failure: CloudBotsFailure }

export type CloudBotNewBotValues = {
  repoId: number | null
  baseBranch: string
  environmentId: string | null
  consented: boolean
  publish: CloudBotPublishDraft
}

export type CloudBotNewBotForm = {
  load: CloudBotRepoOptionsLoad
  link: CloudBotLoginLink
  values: CloudBotNewBotValues
  repo: RepoOption | null
  environment: RepoOptionEnvironment | null
  setValues: (patch: Partial<CloudBotNewBotValues>) => void
  pickRepo: (repo: RepoOption) => void
  reload: () => void
  /** Every field a create needs is set and usable. */
  ready: boolean
  reset: () => void
}

const EMPTY: CloudBotNewBotValues = {
  repoId: null,
  baseBranch: '',
  environmentId: null,
  consented: false,
  publish: DEFAULT_PUBLISH_DRAFT
}

/**
 * The environment a repo starts on: the Cloud project of a desktop project linked to Orca Cloud (a
 * Cloud project is an environment with the same id), else the first built one without secrets.
 */
export function defaultEnvironment(
  repo: Pick<RepoOption, 'environments'>,
  linkedCloudProjectIds: ReadonlySet<string> = new Set()
): RepoOptionEnvironment | null {
  return (
    repo.environments.find(
      (env) => !env.hasSecrets && linkedCloudProjectIds.has(env.environmentId)
    ) ??
    repo.environments.find((env) => !env.hasSecrets && env.activeBuildId) ??
    repo.environments.find((env) => !env.hasSecrets) ??
    null
  )
}

export function useCloudBotNewBotForm(active: boolean): CloudBotNewBotForm {
  const [load, setLoad] = useState<CloudBotRepoOptionsLoad>({ state: 'loading' })
  const [values, setValuesState] = useState<CloudBotNewBotValues>(EMPTY)
  const [attempt, setAttempt] = useState(0)
  const link = useCloudBotClaudeLoginLink(active)
  const linkedIds = useLinkedCloudProjects().ids
  // Read when repo options load: linked projects only pick the default, they don't reload options.
  const linkedRef = useRef(linkedIds)
  useEffect(() => {
    linkedRef.current = linkedIds
  }, [linkedIds])
  useEffect(() => {
    if (!active) {
      return
    }
    let current = true
    setLoad({ state: 'loading' })
    void cloudBotsCall('listRepoOptions', {}).then((result) => {
      if (!current) {
        return
      }
      setLoad(
        result.ok
          ? { state: 'ready', repos: result.value.repos, installUrl: result.value.installUrl }
          : { state: 'error', failure: result.error }
      )
      // One repo: nothing to pick.
      if (result.ok && result.value.repos.length === 1) {
        const [only] = result.value.repos
        setValuesState((previous) =>
          previous.repoId === null
            ? {
                ...previous,
                repoId: only.githubRepoId,
                baseBranch: only.defaultBranch,
                environmentId: defaultEnvironment(only, linkedRef.current)?.environmentId ?? null
              }
            : previous
        )
      }
    })
    return () => {
      current = false
    }
  }, [active, attempt])
  const repos = load.state === 'ready' ? load.repos : []
  const repo = repos.find((entry) => entry.githubRepoId === values.repoId) ?? null
  const environment =
    repo?.environments.find((env) => env.environmentId === values.environmentId) ?? null
  const setValues = useCallback(
    (patch: Partial<CloudBotNewBotValues>) =>
      setValuesState((previous) => ({ ...previous, ...patch })),
    []
  )
  const pickRepo = useCallback(
    (next: RepoOption) => {
      setValuesState((previous) => ({
        ...previous,
        repoId: next.githubRepoId,
        baseBranch: next.defaultBranch,
        environmentId: defaultEnvironment(next, linkedIds)?.environmentId ?? null
      }))
    },
    [linkedIds]
  )
  const ready =
    repo !== null &&
    environment !== null &&
    !environment.hasSecrets &&
    values.baseBranch.trim().length > 0 &&
    values.consented &&
    (link === 'linked' || link === 'unknown')
  return {
    load,
    link,
    values,
    repo,
    environment,
    setValues,
    pickRepo,
    reload: () => setAttempt((n) => n + 1),
    ready,
    reset: () => setValuesState(EMPTY)
  }
}

/** The policy a create sends. Model and budgets start at the server-side defaults' values. */
export function cloudBotPolicyInput(
  form: Pick<CloudBotNewBotForm, 'repo' | 'environment' | 'values'>,
  instructions: string
): PolicyInput | null {
  const { repo, environment, values } = form
  if (!repo || !environment) {
    return null
  }
  return {
    instructions,
    repo: {
      githubRepoId: repo.githubRepoId,
      fullName: repo.fullName,
      installationId: repo.installationId,
      baseBranch: values.baseBranch.trim()
    },
    environment: {
      environmentId: environment.environmentId,
      buildId: environment.activeBuildId,
      machineSize: environment.machineSize === 'large' ? 'large' : 'standard'
    },
    // Claude Code is the only qualified harness at launch (DESIGN 6.5.1); the alias tracks its latest model.
    harness: { agent: NEW_CLOUD_BOT_AGENT, model: 'opus' },
    payer: { kind: 'agent_login', agent: NEW_CLOUD_BOT_AGENT },
    egress: { preset: 'bot-default', extraHosts: [] },
    budgets: { runMaxComputeMin: 120, maxConcurrentWorkers: 2, maxTasksPerRun: 6 },
    publish: publishPolicyInput(values.publish, values.baseBranch.trim())
  }
}
