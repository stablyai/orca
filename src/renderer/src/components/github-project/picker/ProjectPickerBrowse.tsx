import React from 'react'
import { Loader, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type {
  GitHubProjectSettings,
  GitHubProjectSummary
} from '#shared/github/projects/project-types'
import type { GitHubProjectViewError } from '#shared/github/projects/project-result-types'
import { isGitHubProjectRefInputTooLarge } from '#shared/github/projects/project-ref-input'
import {
  githubProjectHost,
  githubProjectIdentityKey
} from '#shared/github/projects/project-identity'
import { filterGitHubProjectPickerProjects } from '#shared/github/projects/project-picker-filter'
import type { ProjectPickerChoice } from './project-picker-selection'
import {
  ProjectPickerError,
  ProjectPickerPartialFailures,
  ProjectPickerRow,
  ProjectPickerSection
} from './ProjectPickerPanels'

type Props = {
  query: string
  onQueryChange: (query: string) => void
  browseHost: string | undefined
  browseError: GitHubProjectViewError | null
  browseLoading: boolean
  browseProjects: GitHubProjectSummary[]
  filteredBrowse: GitHubProjectSummary[]
  partialFailures: { owner: string; message: string }[]
  projectSettings: GitHubProjectSettings
  onChooseProject: (choice: ProjectPickerChoice) => void | Promise<void>
  onUpdateSettings: (
    mutate: (previous: GitHubProjectSettings) => GitHubProjectSettings
  ) => void | Promise<void>
  pasteInput: string
  pasteError: string | null
  pasteBusy: boolean
  canSubmitPasteInput: boolean
  onPasteInputChange: (input: string, error: string | null) => void
  onPaste: () => void | Promise<void>
}

export function ProjectPickerBrowse(props: Props): React.JSX.Element {
  const t = useTranslate()
  const searchLabel = t(
    'auto.components.github.project.ProjectPicker.f492e1b539',
    'Search projects'
  )
  return (
    <div className="flex flex-col">
      <div className="border-b border-border/50 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={searchLabel}
            value={props.query}
            onChange={(event) => props.onQueryChange(event.target.value)}
            placeholder={searchLabel}
            className="h-8 pl-7 text-xs"
          />
        </div>
      </div>
      {props.browseError ? (
        <ProjectPickerError
          error={props.browseError}
          host={props.browseHost ?? props.browseError.host}
        />
      ) : null}
      {!props.browseError && props.partialFailures.length > 0 ? (
        <ProjectPickerPartialFailures failures={props.partialFailures} />
      ) : null}
      <ProjectBrowseRows {...props} />
      <ProjectPasteInput {...props} />
    </div>
  )
}

type SavedProjectRow = GitHubProjectSettings['pinned'][number] & {
  key: string
  title: string
  summary: GitHubProjectSummary | undefined
}

function filterSavedProjects({
  projectSettings: { pinned, recent },
  browseProjects,
  query
}: Pick<Props, 'projectSettings' | 'browseProjects' | 'query'>): {
  pinnedProjects: SavedProjectRow[]
  recentProjects: SavedProjectRow[]
} {
  const withTitle = (project: GitHubProjectSettings['pinned'][number]): SavedProjectRow => {
    const key = githubProjectIdentityKey(project)
    const summary = browseProjects.find((candidate) => githubProjectIdentityKey(candidate) === key)
    return { ...project, key, summary, title: summary?.title ?? `#${project.number}` }
  }
  return {
    pinnedProjects: filterGitHubProjectPickerProjects({
      projects: pinned.map(withTitle),
      pinned: [],
      recent: [],
      query
    }),
    recentProjects: filterGitHubProjectPickerProjects({
      projects: recent.map(withTitle),
      pinned,
      recent: [],
      query
    })
  }
}

function ProjectBrowseRows(props: Props): React.JSX.Element {
  const t = useTranslate()
  const { pinnedProjects, recentProjects } = filterSavedProjects(props)
  const noMatches =
    props.query.trim() !== '' &&
    !props.browseLoading &&
    !props.browseError &&
    pinnedProjects.length === 0 &&
    recentProjects.length === 0 &&
    props.filteredBrowse.length === 0
  return (
    <div className="max-h-[340px] overflow-y-auto p-1 scrollbar-sleek">
      {pinnedProjects.length > 0 ? (
        <ProjectPickerSection
          label={t('auto.components.github.project.ProjectPicker.707843206c', 'Pinned')}
        >
          {pinnedProjects.map((project) => {
            const { key, summary } = project
            return (
              <ProjectPickerRow
                key={key}
                title={project.title}
                subtitle={project.owner}
                onClick={() =>
                  props.onChooseProject({
                    owner: project.owner,
                    ownerType: project.ownerType,
                    number: project.number,
                    host: githubProjectHost(project.host),
                    title: summary?.title
                  })
                }
                onRemovePin={() =>
                  props.onUpdateSettings((previous) => ({
                    ...previous,
                    pinned: previous.pinned.filter(
                      (candidate) => githubProjectIdentityKey(candidate) !== key
                    )
                  }))
                }
              />
            )
          })}
        </ProjectPickerSection>
      ) : null}
      {recentProjects.length > 0 ? <RecentProjects {...props} projects={recentProjects} /> : null}
      {noMatches ? (
        <div className="px-2 py-4 text-center text-xs text-muted-foreground">
          {t(
            'auto.components.github.project.ProjectPickerBrowse.noMatches',
            'No projects match your search.'
          )}
        </div>
      ) : (
        <ProjectPickerSection
          label={t(
            props.browseLoading
              ? 'auto.components.github.project.ProjectPicker.ba0ab9a117'
              : 'auto.components.github.project.ProjectPicker.b787682111',
            props.browseLoading ? 'Browse all (loading…)' : 'Browse all'
          )}
        >
          {props.browseLoading ? (
            <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground">
              <Loader className="size-3 animate-spin" />
              {t('auto.components.github.project.ProjectPicker.7b6d39627e', 'Loading…')}
            </div>
          ) : null}
          {props.filteredBrowse.map((project) => (
            <ProjectPickerRow
              key={githubProjectIdentityKey(project)}
              title={project.title}
              subtitle={project.owner}
              onClick={() =>
                props.onChooseProject({
                  owner: project.owner,
                  ownerType: project.ownerType,
                  number: project.number,
                  host: githubProjectHost(project.host),
                  title: project.title
                })
              }
            />
          ))}
        </ProjectPickerSection>
      )}
    </div>
  )
}

function RecentProjects(props: Props & { projects: SavedProjectRow[] }): React.JSX.Element {
  const t = useTranslate()
  const { projectSettings, projects } = props
  return (
    <ProjectPickerSection
      label={t('auto.components.github.project.ProjectPicker.b3044b7a25', 'Recent')}
    >
      {projects.map((project) => {
        const { key, summary } = project
        return (
          <ProjectPickerRow
            key={key}
            title={project.title}
            subtitle={project.owner}
            canPin={projectSettings.lastViewByProject[key]?.viewId != null}
            onPin={() =>
              props.onUpdateSettings((previous) => ({
                ...previous,
                pinned: [
                  ...previous.pinned,
                  {
                    owner: project.owner,
                    ownerType: project.ownerType,
                    number: project.number,
                    host: githubProjectHost(project.host)
                  }
                ].slice(0, 20)
              }))
            }
            onClick={() =>
              props.onChooseProject({
                owner: project.owner,
                ownerType: project.ownerType,
                number: project.number,
                host: githubProjectHost(project.host),
                title: summary?.title
              })
            }
          />
        )
      })}
    </ProjectPickerSection>
  )
}

function ProjectPasteInput(props: Props): React.JSX.Element {
  const t = useTranslate()
  const addByReferenceLabel = t(
    'auto.components.github.project.ProjectPicker.5113ecc298',
    'Add by URL or owner/number'
  )
  return (
    <div className="border-t border-border/50 p-2">
      <div className="flex gap-2">
        <Input
          aria-label={addByReferenceLabel}
          value={props.pasteInput}
          onChange={(event) => {
            const input = event.target.value
            props.onPasteInputChange(
              input,
              isGitHubProjectRefInputTooLarge(input)
                ? t(
                    'projectViews.error.inputTooLarge',
                    'Project reference is too large to resolve.'
                  )
                : null
            )
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              void props.onPaste()
            }
          }}
          placeholder={addByReferenceLabel}
          className="h-8 text-xs"
        />
        <Button
          size="sm"
          onClick={() => void props.onPaste()}
          disabled={!props.canSubmitPasteInput}
          className="h-8"
        >
          {t('auto.components.github.project.ProjectPicker.fce99a24a7', 'Add')}
        </Button>
      </div>
      {props.pasteError ? (
        <div className="mt-1 text-[11px] text-destructive wrap-anywhere">{props.pasteError}</div>
      ) : null}
    </div>
  )
}
