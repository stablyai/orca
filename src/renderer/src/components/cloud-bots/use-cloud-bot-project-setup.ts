// New bot → Orca Cloud → "Set up" for a repository with no Cloud project yet, without leaving the form.
// A desktop Project for that repository is turned on for Orca Cloud (the Project › Orca Cloud action,
// so the Project stays the source of truth); without one, the Cloud project is made for the repository
// alone, named after it. Either way nobody retypes the repository or a name.
import { useCallback, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  orcaCloudProjectIdOf,
  orcaCloudProjectRepos
} from '../../../../shared/project/cloud/project-cloud-link'
import type { OrcaCloudProjectStatus } from '../../../../shared/hosted-sandbox/cloud-project-api'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { useOrcaCloudProjectsAvailable } from '../settings/repository/project/orca-cloud/use-orca-cloud-project'
import type { RepoOption } from './cloud-bot-repo-options'

export type CloudBotSetupRoute =
  | { kind: 'link'; project: Pick<Project, 'id' | 'displayName'> }
  | { kind: 'create'; name: string }

/** The one desktop Project not yet on Orca Cloud whose only repository is `fullName`, else null. */
export function desktopProjectForRepo<
  P extends Pick<Project, 'members' | 'sourceRepoIds' | 'cloudTarget'>
>(
  fullName: string,
  projects: readonly P[],
  repos: readonly Pick<Repo, 'id' | 'gitRemoteIdentity'>[]
): P | null {
  const wanted = fullName.toLowerCase()
  return (
    projects.find((project) => {
      if (orcaCloudProjectIdOf(project)) {
        return false
      }
      const found = orcaCloudProjectRepos(project, repos)
      return found.ok && found.repos.length === 1 && found.repos[0].fullName === wanted
    }) ?? null
  )
}

/** `owner/name` → `name`: what the Cloud project is called when no desktop Project names it. */
export function cloudProjectNameForRepo(fullName: string): string {
  return fullName.split('/').pop() || fullName
}

/** Why turning a Project on didn't give a linked Cloud project, in the dialog's words. */
function linkFailure(status: OrcaCloudProjectStatus, t: Translate): string | null {
  switch (status.state) {
    case 'linked':
      return null
    case 'refused':
      return t(
        'cloudBots.setup.refused',
        'Orca Cloud can’t run this project as it is. Open its Orca Cloud settings to see why.'
      )
    case 'unlinked':
      return t(
        'cloudBots.setup.askAdmin',
        'Only an owner or admin can turn on Orca Cloud for this project.'
      )
    case 'missing':
      return t(
        'cloudBots.setup.missing',
        'This project’s Orca Cloud project no longer exists. Turn Orca Cloud off and on in its settings.'
      )
  }
}

export type CloudBotProjectSetup = {
  /** Null until main says whether Cloud projects are served. */
  route: CloudBotSetupRoute | null
  busy: boolean
  error: string | null
  /** The new Cloud project (an environment id); its editor replaces the start step. */
  environmentId: string | null
  start: () => Promise<void>
}

export function useCloudBotProjectSetup(
  repo: Pick<RepoOption, 'fullName'>,
  baseBranch: string,
  onCreated: (environmentId: string) => void
): CloudBotProjectSetup {
  const t = useTranslate()
  const projectsAvailable = useOrcaCloudProjectsAvailable()
  const projects = useAppStore((state) => state.projects)
  const repos = useAppStore((state) => state.repos)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [environmentId, setEnvironmentId] = useState<string | null>(null)

  const route = useMemo((): CloudBotSetupRoute | null => {
    if (projectsAvailable === null) {
      return null
    }
    const project = projectsAvailable ? desktopProjectForRepo(repo.fullName, projects, repos) : null
    return project
      ? { kind: 'link', project }
      : { kind: 'create', name: cloudProjectNameForRepo(repo.fullName) }
  }, [projectsAvailable, projects, repos, repo.fullName])

  const start = useCallback(async (): Promise<void> => {
    if (!route || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const id = route.kind === 'link' ? await link(route.project.id) : await create(route.name)
      if (id) {
        setEnvironmentId(id)
        onCreated(id)
      }
    } finally {
      setBusy(false)
    }

    async function link(projectId: string): Promise<string | null> {
      const result = await window.api.orcaCloudProjects?.link(projectId)
      if (!result?.ok) {
        setError(result?.error.message ?? t('cloudBots.setup.failed', 'Couldn’t set this up.'))
        return null
      }
      const failure = linkFailure(result.data, t)
      setError(failure)
      return result.data.state === 'linked' ? result.data.project.id : null
    }

    async function create(name: string): Promise<string | null> {
      const api = window.api.orcaCloudEnvironments
      const result = await api.create({
        name,
        // The slug form, as the environment editor saves a picked repository.
        repos: [{ url: repo.fullName.toLowerCase(), defaultBranch: baseBranch.trim() || null }]
      })
      if (!result.ok) {
        setError(result.error.message)
        return null
      }
      const id = result.data.environment.id
      // The first build checks the clone (and later the install script); the editor shows its log.
      // A failed start leaves the editor's Build button, so it isn't an error here.
      await api.startBuild(id).catch(() => null)
      return id
    }
  }, [route, busy, repo.fullName, baseBranch, onCreated, t])

  return { route, busy, error, environmentId, start }
}
