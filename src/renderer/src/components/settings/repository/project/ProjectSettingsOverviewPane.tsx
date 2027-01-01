import { useMemo } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts,
  type HostScopedRepoKey
} from '#shared/repository/repo-host-identity'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { RepoIconGlyph } from '../../../repo/repo-icon'
import { SettingsNavigationRow } from '../../form-controls/SettingsNavigationRow'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { getSettingsProjectSelectedSetup } from '../../navigation/settings-project-list'
import { groupSettingsCheckoutsByHost } from '../../navigation/settings-checkout-list'
import { useSettingsProjectSuffixes } from '../../navigation/SettingsProjectGroupNav'
import type { SettingsProjectNavSection } from '../../navigation/SettingsProjectNavRow'
import {
  hasMultipleSettingsCheckouts,
  SettingsCheckoutHostCounts
} from '../../navigation/SettingsCheckoutHostCounts'
import type {
  SettingsProjectGroupScriptsEntry,
  SettingsProjectGroupTreeNode,
  SettingsProjectRepoTreeNode,
  SettingsProjectTreeNode
} from '../../navigation/settings-project-tree'

export function formatProjectHeaderSummary(project: Project, repo: Repo, t: Translate): string {
  const members = project.members
  if (members && members.length > 0) {
    const repoCount = members.filter((member) => member.kind === 'git').length
    const folderCount = members.length - repoCount
    const parts: string[] = []
    if (repoCount > 0) {
      parts.push(
        t('settings.project.header.repoCount', '{{count}} repositories', {
          count: repoCount,
          defaultValue_one: '{{count}} repository'
        })
      )
    }
    if (folderCount > 0) {
      parts.push(
        t('settings.project.header.folderCount', '{{count}} folders', {
          count: folderCount,
          defaultValue_one: '{{count}} folder'
        })
      )
    }
    return parts.join(' · ')
  }
  return isFolderRepo(repo)
    ? t('settings.project.header.folderCount', '{{count}} folders', {
        count: 1,
        defaultValue_one: '{{count}} folder'
      })
    : t('settings.project.header.repoCount', '{{count}} repositories', {
        count: 1,
        defaultValue_one: '{{count}} repository'
      })
}

type OverviewGroupBucket = {
  key: string
  groupNode?: SettingsProjectGroupTreeNode
  titlePrefix?: string
  repoNodes: SettingsProjectRepoTreeNode[]
  scriptsEntries: readonly SettingsProjectGroupScriptsEntry[]
}

function collectOverviewBuckets(
  nodes: readonly SettingsProjectTreeNode[],
  titlePrefix?: string
): OverviewGroupBucket[] {
  const buckets: OverviewGroupBucket[] = []
  const directRepos: SettingsProjectRepoTreeNode[] = []
  const groupNodes: SettingsProjectGroupTreeNode[] = []

  for (const node of nodes) {
    if (node.kind === 'repo') {
      directRepos.push(node)
    } else {
      groupNodes.push(node)
    }
  }

  if (directRepos.length > 0) {
    buckets.push({
      key: titlePrefix ? `ungrouped:${titlePrefix}` : 'ungrouped',
      repoNodes: directRepos,
      scriptsEntries: []
    })
  }

  for (const groupNode of groupNodes) {
    const childRepos: SettingsProjectRepoTreeNode[] = []
    const nestedGroups: SettingsProjectGroupTreeNode[] = []
    for (const child of groupNode.children) {
      if (child.kind === 'repo') {
        childRepos.push(child)
      } else {
        nestedGroups.push(child)
      }
    }
    const nextPrefix = titlePrefix
      ? `${titlePrefix} / ${groupNode.group.name}`
      : groupNode.group.name
    if (childRepos.length > 0 || groupNode.scriptsEntries.length > 0) {
      buckets.push({
        key: `group:${groupNode.group.id}`,
        groupNode,
        titlePrefix,
        repoNodes: childRepos,
        scriptsEntries: groupNode.scriptsEntries
      })
    }
    if (nestedGroups.length > 0) {
      buckets.push(...collectOverviewBuckets(nestedGroups, nextPrefix))
    }
  }

  return buckets
}

function ProjectOverviewRow({
  section,
  suffix,
  reposByKey,
  projectByRepoKey,
  onSelectSection
}: {
  section: SettingsProjectNavSection
  suffix?: string
  reposByKey: ReadonlyMap<HostScopedRepoKey, Repo>
  projectByRepoKey: ReadonlyMap<HostScopedRepoKey, Project>
  onSelectSection: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const settingsProject = section.project
  const setups = settingsProject?.setups ?? []
  const representativeSetup = getSettingsProjectSelectedSetup(
    setups.filter((setup) => setup.repoId === settingsProject?.representativeRepoId),
    undefined,
    undefined
  )
  const representativeKey =
    representativeSetup &&
    getRepoHostIdentityForParts(representativeSetup.repoId, representativeSetup.hostId)
  const representativeRepo = representativeKey && reposByKey.get(representativeKey)
  const project =
    (representativeKey && projectByRepoKey.get(representativeKey)) ?? settingsProject?.project
  const hostCount = groupSettingsCheckoutsByHost(setups).length
  const description =
    hostCount > 1
      ? t('auto.hooks.useSettingsNavigationMetadata.projectHostsSummary', '{{value0}} hosts', {
          value0: hostCount
        })
      : undefined
  const value =
    project && representativeRepo
      ? formatProjectHeaderSummary(project, representativeRepo, t)
      : undefined
  const multipleCheckouts = hasMultipleSettingsCheckouts(settingsProject)
  const path = hostCount > 1 ? undefined : (setups[0]?.path ?? representativeRepo?.path)
  const title =
    suffix && !multipleCheckouts && suffix !== path ? `${section.title} (${suffix})` : section.title

  return (
    <SettingsNavigationRow
      icon={
        <RepoIconGlyph
          repoIcon={section.repoIcon}
          color={section.badgeColor}
          className="size-5 shrink-0"
          iconClassName="size-4"
        />
      }
      title={title}
      titleAccessory={
        multipleCheckouts ? <SettingsCheckoutHostCounts setups={setups} /> : undefined
      }
      description={description}
      path={path}
      wrapPath={suffix === path}
      value={value}
      onClick={() => onSelectSection(section.id)}
    />
  )
}

function ProjectOverviewGroupCard({
  bucket,
  projectSuffixes,
  reposByKey,
  projectByRepoKey,
  onSelectSection
}: {
  bucket: OverviewGroupBucket
  projectSuffixes: ReadonlyMap<string, string>
  reposByKey: ReadonlyMap<HostScopedRepoKey, Repo>
  projectByRepoKey: ReadonlyMap<HostScopedRepoKey, Project>
  onSelectSection: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const group = bucket.groupNode?.group
  const hostId = group ? getRepoExecutionHostId(group) : LOCAL_EXECUTION_HOST_ID
  const isRemoteHost = group !== undefined && hostId !== LOCAL_EXECUTION_HOST_ID
  const remoteHostLabel = useAppStore((state) =>
    isRemoteHost ? selectExecutionHostDisplayLabel(state, hostId, { t }) : null
  )
  const baseTitle = group
    ? bucket.titlePrefix
      ? `${bucket.titlePrefix} / ${group.name}`
      : group.name
    : undefined
  const title = baseTitle && remoteHostLabel ? `${baseTitle} (${remoteHostLabel})` : baseTitle

  return (
    <SettingsGroup title={title}>
      {bucket.scriptsEntries.map((entry) => (
        <SettingsNavigationRow
          key={entry.sectionId}
          icon={<SlidersHorizontal className="size-4" />}
          title={t('settings.projects.scripts', 'Scripts')}
          path={entry.group.parentPath ?? undefined}
          onClick={() => onSelectSection(entry.sectionId)}
        />
      ))}
      {bucket.repoNodes.map((node) => (
        <ProjectOverviewRow
          key={node.section.project?.selectionKey ?? node.section.id}
          section={node.section}
          suffix={projectSuffixes.get(node.section.id)}
          reposByKey={reposByKey}
          projectByRepoKey={projectByRepoKey}
          onSelectSection={onSelectSection}
        />
      ))}
    </SettingsGroup>
  )
}

export function ProjectSettingsOverviewPane({
  projectTree,
  repoSections,
  repos,
  projectByRepoKey,
  onSelectSection
}: {
  projectTree: readonly SettingsProjectTreeNode[]
  repoSections: readonly SettingsProjectNavSection[]
  repos: readonly Repo[]
  projectByRepoKey: ReadonlyMap<HostScopedRepoKey, Project>
  onSelectSection: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const projectSuffixes = useSettingsProjectSuffixes(repoSections)
  const reposByKey = useMemo(
    () => new Map(repos.map((repo) => [getRepoHostIdentity(repo), repo] as const)),
    [repos]
  )
  const buckets = useMemo(() => collectOverviewBuckets(projectTree), [projectTree])

  if (buckets.length === 0) {
    return (
      <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed border-border/60 bg-card/30 px-6 py-10 text-center text-sm text-muted-foreground">
        {t('auto.components.settings.SettingsSidebar.df38d612b7', 'No projects added yet.')}
      </div>
    )
  }

  return (
    <div className="space-y-7">
      {buckets.map((bucket) => (
        <ProjectOverviewGroupCard
          key={bucket.key}
          bucket={bucket}
          projectSuffixes={projectSuffixes}
          reposByKey={reposByKey}
          projectByRepoKey={projectByRepoKey}
          onSelectSection={onSelectSection}
        />
      ))}
    </div>
  )
}
